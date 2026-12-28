# SQLite-based data storage
from database import get_db, dict_from_row, dicts_from_rows
import hashlib
import secrets #For generating random salts
import sqlite3
# init_db() is intentionally NOT called here. Doing it at module import
# means every gunicorn worker runs 11 CREATE TABLE/INDEX statements over
# the network against Turso on boot, which blows past gunicorn's worker
# timeout on cold starts. app.create_app() calls it once during startup.

def create_game(name: str, holes: int, players=None, user_id=None,
                place_id=None, place_name=None) -> dict:
    """Create and return a new game record.
    players: list[str] of player names
    place_id/place_name: the real course it was played at, if any
    """
    players = [p.strip() for p in (players or []) if str(p).strip()]
    holes = int(holes)

    with get_db() as conn:
        cursor = conn.cursor()

        # Create game
        cursor.execute(
            "INSERT INTO games (user_id, name, holes, place_id, place_name) VALUES (?, ?, ?, ?, ?)",
            (user_id, name, holes, place_id, place_name)
        )
        game_id = cursor.lastrowid

        # Add players to game
        for i, player in enumerate(players):
            cursor.execute(
                "INSERT INTO game_players (game_id, player_name, position) VALUES (?, ?, ?)",
                (game_id, player, i)
            )

        # Initialize scores (all None)
        for player in players:
            for hole in range(holes):
                cursor.execute(
                    "INSERT INTO scores (game_id, player_name, hole_number, score) VALUES (?, ?, ?, ?)",
                    (game_id, player, hole, None)
                )

        conn.commit()

        # Return the complete game object
        return get_game(game_id)

def list_games(user_id=None) -> list[dict]:
    """Return all games (newest last for now). Uses 3 queries total instead of 2N+1."""
    with get_db() as conn:
        cursor = conn.cursor()
        if user_id is not None:
            cursor.execute(
                "SELECT * FROM games WHERE user_id = ? ORDER BY created_at",
                (user_id,)
            )
        else:
            cursor.execute("SELECT * FROM games ORDER BY created_at")

        games = dicts_from_rows(cursor, cursor.fetchall())
        if not games:
            return games

        game_ids = [g['id'] for g in games]
        placeholders = ",".join("?" for _ in game_ids)

        # Fetch all players for these games in one query
        cursor.execute(
            f"SELECT game_id, player_name FROM game_players WHERE game_id IN ({placeholders}) ORDER BY game_id, position",
            game_ids,
        )
        players_by_game: dict[int, list[str]] = {gid: [] for gid in game_ids}
        for gid, name in cursor.fetchall():
            players_by_game[gid].append(name)

        # Fetch all scores for these games in one query
        cursor.execute(
            f"SELECT game_id, player_name, hole_number, score FROM scores WHERE game_id IN ({placeholders})",
            game_ids,
        )
        scores_rows = cursor.fetchall()

        games_by_id: dict[int, dict] = {}
        for game in games:
            gid = game['id']
            players = players_by_game.get(gid, [])
            game['players'] = players
            game['scores'] = {p: [None] * game['holes'] for p in players}
            games_by_id[gid] = game

        for gid, player_name, hole_number, score in scores_rows:
            game = games_by_id.get(gid)
            if game is None:
                continue
            game_scores = game['scores']
            if player_name in game_scores and 0 <= hole_number < game['holes']:
                game_scores[player_name][hole_number] = score

        return games

def get_game(game_id: int, user_id=None) -> dict | None:
    """Find a single game by id. Return None if missing.

    When user_id is given, only return the game if that user owns it —
    callers handling authenticated requests MUST pass user_id.
    """
    with get_db() as conn:
        cursor = conn.cursor()

        # Get game
        if user_id is not None:
            cursor.execute("SELECT * FROM games WHERE id = ? AND user_id = ?", (game_id, user_id))
        else:
            cursor.execute("SELECT * FROM games WHERE id = ?", (game_id,))
        game_row = cursor.fetchone()
        if not game_row:
            return None

        game = dict_from_row(cursor, game_row)

        # Get players
        cursor.execute(
            "SELECT player_name FROM game_players WHERE game_id = ? ORDER BY position",
            (game_id,)
        )
        game['players'] = [row[0] for row in cursor.fetchall()]

        # Get scores
        cursor.execute(
            "SELECT player_name, hole_number, score FROM scores WHERE game_id = ? ORDER BY player_name, hole_number",
            (game_id,)
        )
        scores_data = cursor.fetchall()

        # Rebuild scores dict
        scores = {}
        for player in game['players']:
            scores[player] = [None] * game['holes']

        for player_name, hole_number, score in scores_data:
            if player_name in scores and 0 <= hole_number < game['holes']:
                scores[player_name][hole_number] = score

        game['scores'] = scores
        return game

def update_game(game_id: int, *, name=None, holes=None, players=None, user_id=None) -> dict | None:
    """Update game fields. Handles resizing scores when holes/players change.

    When user_id is given, only the owner's game can be updated.
    """
    game = get_game(game_id, user_id)
    if not game:
        return None

    with get_db() as conn:
        cursor = conn.cursor()

        # Update name if provided
        if name is not None:
            clean_name = str(name).strip() or game["name"]
            cursor.execute("UPDATE games SET name = ? WHERE id = ?", (clean_name, game_id))

        # Update holes if provided
        if holes is not None:
            new_holes = int(holes)
            if new_holes != game["holes"]:
                cursor.execute("UPDATE games SET holes = ? WHERE id = ?", (new_holes, game_id))

                # Handle score resizing
                for player in game['players']:
                    if new_holes > game["holes"]:
                        # Add new holes with None scores
                        for hole in range(game["holes"], new_holes):
                            cursor.execute(
                                "INSERT INTO scores (game_id, player_name, hole_number, score) VALUES (?, ?, ?, ?)",
                                (game_id, player, hole, None)
                            )
                    else:
                        # Remove excess holes
                        cursor.execute(
                            "DELETE FROM scores WHERE game_id = ? AND hole_number >= ?",
                            (game_id, new_holes)
                        )

        # Update players if provided
        if players is not None:
            new_players = [str(p).strip() for p in players if str(p).strip()]

            # Remove old players
            cursor.execute("DELETE FROM game_players WHERE game_id = ?", (game_id,))
            cursor.execute("DELETE FROM scores WHERE game_id = ?", (game_id,))

            # Add new players
            current_holes = holes if holes is not None else game["holes"]
            for i, player in enumerate(new_players):
                cursor.execute(
                    "INSERT INTO game_players (game_id, player_name, position) VALUES (?, ?, ?)",
                    (game_id, player, i)
                )

                # Add scores for this player (keep existing if player existed before)
                for hole in range(current_holes):
                    old_score = None
                    if player in game['scores'] and hole < len(game['scores'][player]):
                        old_score = game['scores'][player][hole]

                    cursor.execute(
                        "INSERT INTO scores (game_id, player_name, hole_number, score) VALUES (?, ?, ?, ?)",
                        (game_id, player, hole, old_score)
                    )

        conn.commit()
        return get_game(game_id, user_id)


def create_player(name: str, *, wins: int = 0, user_id=None) -> dict:
    """Create and return a player record."""
    clean = " ".join(str(name).split())
    if not clean:
        raise ValueError("Name is required")

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO players (user_id, name, wins) VALUES (?, ?, ?)",
            (user_id, clean, int(wins))
        )
        player_id = cursor.lastrowid
        conn.commit()

        return {"id": player_id, "name": clean, "wins": int(wins)}

def list_players(user_id=None) -> list[dict]:
    """Return all players (newest last)"""
    with get_db() as conn:
        cursor = conn.cursor()
        if user_id is not None:
            cursor.execute(
                "SELECT * FROM players WHERE user_id = ? ORDER BY created_at",
                (user_id,)
            )
        else:
            cursor.execute("SELECT * FROM players ORDER BY created_at")

        return dicts_from_rows(cursor, cursor.fetchall())

def get_player(player_id: int) -> dict | None:
    """Return a single player by id, or None."""
    try:
        pid = int(player_id)
    except (TypeError, ValueError):
        return None

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM players WHERE id = ?", (pid,))
        row = cursor.fetchone()
        return dict_from_row(cursor, row)
    
def update_player_wins(player_name: str, user_id=None) -> bool:
    #increment wins for a player by their name
    with get_db() as conn:
        cursor = conn.cursor()
        #Try to find the existing player
        if user_id is not None:
            cursor.execute(
                "UPDATE players SET wins = wins + 1 WHERE name = ? AND user_id = ?",
                (player_name, user_id)
            )
        else:
            cursor.execute(
                "UPDATE players SET wins = wins + 1 WHERE name = ? AND user_id IS NULL",
                (player_name,)
            )
        if cursor.rowcount > 0:
            conn.commit()
            return True
        #If no existing player is found, create one with 1 win
        try:
            cursor.execute(
                "INSERT INTO players (user_id, name, wins) VALUES (?,?,1)",
                (user_id, player_name)
            )
            conn.commit()
            return True
        except Exception as e:
            #Handle race condition if player was created between UPDATE and INSERT.
            #sqlite3 raises IntegrityError; libsql surfaces constraint violations
            #as its own error type, so match on the message as well.
            if isinstance(e, sqlite3.IntegrityError) or "constraint" in str(e).lower():
                return False
            raise


def mark_game_finished(game_id: int, user_id) -> bool:
    """Mark a game finished. Returns True only the first time, so the caller
    can award wins exactly once however often the results page is opened."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE games SET finished_at = CURRENT_TIMESTAMP "
            "WHERE id = ? AND user_id = ? AND finished_at IS NULL",
            (game_id, user_id)
        )
        first_time = cursor.rowcount > 0
        conn.commit()
        return first_time


def set_score(game_id: int, player: str, hole_index: int, score, user_id=None) -> dict | None:
    """Set score (or None) for player at hole_index (0-based).

    When user_id is given, only the owner's game can be scored.
    """
    game = get_game(game_id, user_id)
    if not game:
        return None

    name = str(player).strip()
    if name not in game["scores"]:
        return None

    try:
        h = int(hole_index)
    except (TypeError, ValueError):
        return None

    if not (0 <= h < game["holes"]):
        return None

    val = None if score is None else int(score)

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE scores SET score = ? WHERE game_id = ? AND player_name = ? AND hole_number = ?",
            (val, game_id, name, h)
        )
        conn.commit()

    return get_game(game_id, user_id)


def create_course(name: str, holes: int, user_id=None) -> dict:
    """Create and return a course record."""
    clean = " ".join(str(name).split())
    holes = int(holes)

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO courses (user_id, name, holes) VALUES (?, ?, ?)",
            (user_id, clean, holes)
        )
        course_id = cursor.lastrowid
        conn.commit()

        return {"id": course_id, "name": clean, "holes": holes}

def list_courses(user_id=None) -> list[dict]:
    """Return all courses"""
    with get_db() as conn:
        cursor = conn.cursor()
        if user_id is not None:
            cursor.execute(
                "SELECT * FROM courses WHERE user_id = ? ORDER BY created_at",
                (user_id,)
            )
        else:
            cursor.execute("SELECT * FROM courses ORDER BY created_at")

        return dicts_from_rows(cursor, cursor.fetchall())

def get_course(course_id: int) -> dict | None:
    """Return a single course by id, or None."""
    try:
        cid = int(course_id)
    except (TypeError, ValueError):
        return None

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM courses WHERE id = ?", (cid,))
        row = cursor.fetchone()
        return dict_from_row(cursor, row)

def delete_player(player_id: int, user_id=None) -> bool:
    """Delete a player by id. Returns True if deleted, False if not found."""
    try:
        pid = int(player_id)
    except (TypeError, ValueError):
        return False

    with get_db() as conn:
        cursor = conn.cursor()
        if user_id is not None:
            cursor.execute("DELETE FROM players WHERE id = ? AND user_id = ?", (pid, user_id))
        else:
            cursor.execute("DELETE FROM players WHERE id = ?", (pid,))
        conn.commit()
        return cursor.rowcount > 0

def delete_course(course_id: int, user_id=None) -> bool:
    """Delete a course by id. Returns True if deleted, False if not found."""
    try:
        cid = int(course_id)
    except (TypeError, ValueError):
        return False

    with get_db() as conn:
        cursor = conn.cursor()
        if user_id is not None:
            cursor.execute("DELETE FROM courses WHERE id = ? AND user_id = ?", (cid, user_id))
        else:
            cursor.execute("DELETE FROM courses WHERE id = ?", (cid,))
        conn.commit()
        return cursor.rowcount > 0

def decrement_player_wins(player_name: str, user_id=None, count: int = 1) -> bool:
    """Decrement wins for a player by name. Used when deleting games."""
    with get_db() as conn:
        cursor = conn.cursor()
        if user_id is not None:
            cursor.execute(
                "UPDATE players SET wins = MAX(0, wins - ?) WHERE name = ? AND user_id = ?",
                (count, player_name, user_id)
            )
        else:
            cursor.execute(
                "UPDATE players SET wins = MAX(0, wins - ?) WHERE name = ? AND user_id IS NULL",
                (count, player_name)
            )
        conn.commit()
        return cursor.rowcount > 0

def delete_game(game_id: int, user_id=None) -> bool:
    """Delete a game by id. Returns True if deleted, False if not found."""
    try:
        gid = int(game_id)
    except (TypeError, ValueError):
        return False

    with get_db() as conn:
        cursor = conn.cursor()

        # Verify the game exists (and belongs to the user) BEFORE deleting anything.
        # This is also required for correctness on libsql, where cursor.rowcount is
        # cumulative per connection, so checking it after multiple DELETEs lies.
        if user_id is not None:
            cursor.execute("SELECT id FROM games WHERE id = ? AND user_id = ?", (gid, user_id))
        else:
            cursor.execute("SELECT id FROM games WHERE id = ?", (gid,))
        if cursor.fetchone() is None:
            return False

        # Delete related data first (foreign key constraints)
        cursor.execute("DELETE FROM game_players WHERE game_id = ?", (gid,))
        cursor.execute("DELETE FROM scores WHERE game_id = ?", (gid,))
        cursor.execute("DELETE FROM games WHERE id = ?", (gid,))

        conn.commit()
        return True

def create_user(username: str, password: str) -> dict:

    """
      Create a new user account with secure password storage.
      
      How password security works:
      1. Generate a random 'salt' (random bytes)
      2. Combine password + salt and hash it 
      3. Store the salt + hash (NOT the original password)
      4. When user logs in, repeat process and compare hashes
      
      Args:
          username: Unique username for the account
          password: Plain text password (we'll hash it securely)
          
      Returns:
          dict: User record with id, username, created_at
          
      Raises:
          ValueError: If username already exists or is invalid
      """
    #Clean and validate username
    clean_username = username.strip().lower()
    if not clean_username:
        raise ValueError("Username cannot be empty")
    if len(clean_username) < 3 or len(clean_username) > 30:
        raise ValueError("Username must be between 3 and 30 characters")
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM users WHERE username = ?", (clean_username,))
        existing_user = cursor.fetchone()

        if existing_user:
            raise ValueError("Username already exists")
    #Salt = random bytes that make each password hash unique
    salt = secrets.token_bytes(32) #Generate 32 random bytes
    password_hash = hashlib.pbkdf2_hmac(
        'sha256',                         #Hash algorithm
        password.encode('utf-8'),        #Convert password to bytes
        salt,                            #The random salt
        100000                           #Number of iterations (security)
    )
    #Store salt and hash to verify login later 
    #Convert bytes to hex strings for database storage
    salt_hex = salt.hex()   #Convert salt bytes to text
    hash_hex = password_hash.hex() #Convert hash bytes to text

    #Insert user into database
    with get_db() as conn:
        cursor = conn.cursor()
        #Insert new user with username, salt, and hash
        cursor.execute(
            "INSERT INTO users (username, password_salt, password_hash) VALUES (?, ?, ?)",
            (clean_username, salt_hex, hash_hex)
        )
        #Get the ID of the user we just created
        user_id = cursor.lastrowid
        #Save changes to database
        conn.commit()
        #Return user info (Without the password data for security)
        return {
            "id": user_id,
            "username": clean_username,
            "created_at": "just created" #Could query for exact timestamp if needed
        }
def authenticate_user(username: str, password: str) -> dict | None:
    """
      Verify user login credentials and return user info if valid.
      
      How login verification works:
      1. Find user by username in database
      2. Get their stored salt and password hash  
      3. Hash the entered password using their salt
      4. Compare new hash with stored hash
      5. If they match = login success!
      
      Args:
          username: Username to look up
          password: Plain text password to verify
          
      Returns:
          dict: User info (id, username) if login successful
          None: If username doesn't exist or password is wrong
      """
    #Clean username and find user in database
    clean_username = username.strip().lower()
    with get_db() as conn:
        cursor = conn.cursor()
        #Get ALL columns (*) FROM users table WHERE username matches
        cursor.execute("SELECT * FROM users WHERE username = ?", (clean_username,))
        user_row = cursor.fetchone()  # Get one result

        #If no user found, return None (login failed)
        if not user_row:
            return None
        #Extract stores salt and hash from database row
        stored_salt_hex = user_row[2] #password_salt column
        stored_hash_hex = user_row[3] #password_hash column

        #Convert hex strings back to bytes
        stored_salt = bytes.fromhex(stored_salt_hex)
        stored_hash = bytes.fromhex(stored_hash_hex)

        #Hash the entered password using the stored salt
        #This is the SAME process as create_user, but using THEIR salt
        entered_password_hash = hashlib.pbkdf2_hmac(
        'sha256',                           # Same algorithm
        password.encode('utf-8'),           # The password they just entered
        stored_salt,                        # Their unique salt from database
        100000                              # Same number of iterations
        )
        #Compare and return result
        if entered_password_hash == stored_hash:
            return {
                "id": user_row[0],
                "username": user_row[1],
                "authenticated": True
            }
        else:
            return None

def delete_user(user_id: int) -> bool:
    """
    Permanently delete a user and all their associated data.

    This function will:
    1. Delete the scores and player rows belonging to the user's games
    2. Delete all games created by the user
    3. Delete all players created by the user
    4. Delete all courses created by the user
    5. Delete the user account itself

    Child rows are deleted explicitly rather than relying on the ON DELETE
    CASCADE declared in database.py. SQLite enforces cascades only when
    `PRAGMA foreign_keys = ON` is set per connection, which get_db() does not
    do, and the Turso HTTP path does not honour it the same way as the local
    sqlite3 fallback. Deleting in order works identically on both backends.

    This matters beyond tidiness: `scores` and `game_players` hold free-text
    player names, which are usually other people and often children. Leaving
    them behind would contradict the deletion promise in the privacy policy.

    Args:
        user_id: ID of the user to delete

    Returns:
        bool: True if deletion was successful, False otherwise
    """
    try:
        with get_db() as conn:
            cursor = conn.cursor()

            # Child rows first, scoped to the user's games via subquery so this
            # stays a single statement regardless of how many games there are.
            cursor.execute(
                "DELETE FROM scores WHERE game_id IN "
                "(SELECT id FROM games WHERE user_id = ?)",
                (user_id,),
            )
            cursor.execute(
                "DELETE FROM game_players WHERE game_id IN "
                "(SELECT id FROM games WHERE user_id = ?)",
                (user_id,),
            )

            # Delete all user's games
            cursor.execute("DELETE FROM games WHERE user_id = ?", (user_id,))

            # Delete all user's players
            cursor.execute("DELETE FROM players WHERE user_id = ?", (user_id,))

            # Delete all user's courses
            cursor.execute("DELETE FROM courses WHERE user_id = ?", (user_id,))

            # Delete the user's course ratings
            cursor.execute("DELETE FROM place_ratings WHERE user_id = ?", (user_id,))

            # End every assistant connection (oauth.py)
            cursor.execute(
                "DELETE FROM oauth_tokens WHERE grant_id IN "
                "(SELECT id FROM oauth_grants WHERE user_id = ?)",
                (user_id,),
            )
            cursor.execute("DELETE FROM oauth_grants WHERE user_id = ?", (user_id,))
            cursor.execute("DELETE FROM oauth_codes WHERE user_id = ?", (user_id,))

            # Finally, delete the user account
            cursor.execute("DELETE FROM users WHERE id = ?", (user_id,))

            # Commit all the deletions
            conn.commit()

            return True
    except Exception as e:
        print(f"Error deleting user {user_id}: {e}")
        return False

# --- Live shared scorecards --------------------------------------------------

# No 0/O, 1/I/L: a code is read aloud and typed on a phone.
SHARE_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
SHARE_CODE_LENGTH = 6


def normalize_share_code(code) -> str | None:
    """Upper-case and strip a typed code. None if it can't be a valid code."""
    clean = "".join(str(code or "").split()).upper()
    if len(clean) != SHARE_CODE_LENGTH or any(c not in SHARE_CODE_ALPHABET for c in clean):
        return None
    return clean


def _is_constraint_error(e: Exception) -> bool:
    return isinstance(e, sqlite3.IntegrityError) or "constraint" in str(e).lower()


def ensure_share_code(game_id: int, user_id) -> str | None:
    """Return the game's join code, creating one the first time. Owner only.
    Returns None if the game doesn't exist or isn't this user's."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT share_code FROM games WHERE id = ? AND user_id = ?", (game_id, user_id))
        row = cursor.fetchone()
        if row is None:
            return None
        if row[0]:
            return row[0]

        for _ in range(8):
            code = "".join(secrets.choice(SHARE_CODE_ALPHABET) for _ in range(SHARE_CODE_LENGTH))
            try:
                cursor.execute(
                    "UPDATE games SET share_code = ? WHERE id = ? AND user_id = ? AND share_code IS NULL",
                    (code, game_id, user_id)
                )
                conn.commit()
            except Exception as e:
                if _is_constraint_error(e):
                    conn.rollback()
                    continue  # code already taken by another game; pick another
                raise
            # Re-read: a second tap racing this one may have set it first.
            cursor.execute("SELECT share_code FROM games WHERE id = ?", (game_id,))
            row = cursor.fetchone()
            return row[0] if row else None
    raise RuntimeError("Could not generate a unique share code")


def clear_share_code(game_id: int, user_id) -> bool:
    """Stop sharing: the old code stops working. Owner only."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE games SET share_code = NULL WHERE id = ? AND user_id = ?",
            (game_id, user_id)
        )
        changed = cursor.rowcount > 0
        conn.commit()
        return changed


def get_game_id_by_share_code(code: str) -> int | None:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM games WHERE share_code = ?", (code,))
        row = cursor.fetchone()
        return row[0] if row else None


def finished_within(game: dict, hours: int) -> bool:
    """True if the game's finished_at is less than `hours` old."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT 1 FROM games WHERE id = ? AND finished_at IS NOT NULL "
            "AND finished_at >= datetime('now', ?)",
            (game["id"], f"-{int(hours)} hours")
        )
        return cursor.fetchone() is not None


# --- Course places: leaderboard opt-in, ratings, leaderboard -----------------

def set_leaderboard_opt_in(game_id: int, user_id, opt_in: bool) -> dict | None:
    """Owner only. Returns the updated game, or None if not found/not owned."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE games SET leaderboard_opt_in = ? WHERE id = ? AND user_id = ?",
            (1 if opt_in else 0, game_id, user_id)
        )
        changed = cursor.rowcount > 0
        conn.commit()
    if not changed:
        return None
    return get_game(game_id, user_id)


def upsert_place_rating(place_id: str, stars: int, place_name=None, user_id=None, device_id=None) -> None:
    """One rating per (place, user) or (place, device). Re-rating updates it."""
    if user_id is not None:
        where, key = "place_id = ? AND user_id = ?", (place_id, user_id)
        device_id = None
    elif device_id:
        where, key = "place_id = ? AND device_id = ? AND user_id IS NULL", (place_id, device_id)
    else:
        raise ValueError("user_id or device_id is required")

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            f"UPDATE place_ratings SET stars = ?, place_name = COALESCE(?, place_name), "
            f"updated_at = CURRENT_TIMESTAMP WHERE {where}",
            (stars, place_name, *key)
        )
        if cursor.rowcount <= 0:
            try:
                cursor.execute(
                    "INSERT INTO place_ratings (place_id, place_name, user_id, device_id, stars) "
                    "VALUES (?, ?, ?, ?, ?)",
                    (place_id, place_name, user_id, device_id, stars)
                )
            except Exception as e:
                if not _is_constraint_error(e):
                    raise
                # Lost a race with a second tap: that row exists now, update it.
                conn.rollback()
                cursor.execute(
                    f"UPDATE place_ratings SET stars = ?, updated_at = CURRENT_TIMESTAMP WHERE {where}",
                    (stars, *key)
                )
        conn.commit()


def place_summary(place_id: str, user_id=None, device_id=None) -> dict:
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT AVG(stars), COUNT(*) FROM place_ratings WHERE place_id = ?",
            (place_id,)
        )
        avg, count = cursor.fetchone()
        my_rating = None
        if user_id is not None:
            cursor.execute(
                "SELECT stars FROM place_ratings WHERE place_id = ? AND user_id = ?",
                (place_id, user_id)
            )
            row = cursor.fetchone()
            my_rating = row[0] if row else None
        elif device_id:
            cursor.execute(
                "SELECT stars FROM place_ratings WHERE place_id = ? AND device_id = ? AND user_id IS NULL",
                (place_id, device_id)
            )
            row = cursor.fetchone()
            my_rating = row[0] if row else None
    return {
        "place_id": place_id,
        "rating_avg": round(float(avg), 2) if avg is not None else None,
        "rating_count": int(count or 0),
        "my_rating": my_rating,
    }


def place_leaderboard_rows(place_id: str, period: str) -> list[dict]:
    """Every complete player round at this place from finished, opted-in games.

    A row is one player's round where every hole has a score. Returns
    [{player_name, total, holes, played_at}] unsorted; the route groups by
    hole count and ranks.
    """
    sql = (
        "SELECT g.holes, g.finished_at, s.player_name, SUM(s.score), COUNT(s.score) "
        "FROM games g "
        "JOIN game_players gp ON gp.game_id = g.id "
        "JOIN scores s ON s.game_id = g.id AND s.player_name = gp.player_name "
        "WHERE g.place_id = ? AND g.leaderboard_opt_in = 1 AND g.finished_at IS NOT NULL "
        "AND s.hole_number < g.holes "
    )
    params = [place_id]
    if period == "week":
        sql += "AND g.finished_at >= datetime('now', '-7 days') "
    sql += "GROUP BY g.id, s.player_name HAVING COUNT(s.score) = g.holes"

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(sql, params)
        rows = cursor.fetchall()
    return [
        {"player_name": name, "total": int(total), "holes": int(holes), "played_at": finished_at}
        for holes, finished_at, name, total, _scored in rows
    ]


def place_display_name(place_id: str) -> str | None:
    """Best-known name for a place: latest game there, else latest rating."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT place_name FROM games WHERE place_id = ? AND place_name IS NOT NULL "
            "ORDER BY id DESC LIMIT 1",
            (place_id,)
        )
        row = cursor.fetchone()
        if row and row[0]:
            return row[0]
        cursor.execute(
            "SELECT place_name FROM place_ratings WHERE place_id = ? AND place_name IS NOT NULL "
            "ORDER BY updated_at DESC LIMIT 1",
            (place_id,)
        )
        row = cursor.fetchone()
        return row[0] if row else None


# --- Bulk writes for the connector -------------------------------------------
# Each statement is a separate trip to Turso, so these write a whole scorecard
# in one statement instead of one per hole.

def _upsert_scores(cursor, game_id, rows):
    """rows: [(player, hole_index, score or None)]"""
    cursor.execute(
        "INSERT INTO scores (game_id, player_name, hole_number, score) VALUES "
        + ", ".join("(?, ?, ?, ?)" for _ in rows)
        + " ON CONFLICT (game_id, player_name, hole_number) DO UPDATE SET score = excluded.score",
        [v for player, hole, score in rows for v in (game_id, player, hole, score)]
    )


def create_scorecard(user_id, name, holes, players, *, scores=None, place_id=None,
                     place_name=None, played_at=None) -> dict:
    """A new game with every score already in place. With played_at
    ("YYYY-MM-DD HH:MM:SS") it is saved as a finished game from that time."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO games (user_id, name, holes, place_id, place_name, created_at, finished_at) "
            "VALUES (?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)",
            (user_id, name, holes, place_id, place_name, played_at, played_at)
        )
        game_id = cursor.lastrowid
        cursor.execute(
            "INSERT INTO game_players (game_id, player_name, position) VALUES "
            + ", ".join("(?, ?, ?)" for _ in players),
            [v for i, p in enumerate(players) for v in (game_id, p, i)]
        )
        _upsert_scores(cursor, game_id, [
            (p, h, scores[p][h] if scores else None) for p in players for h in range(holes)])
        conn.commit()
    return get_game(game_id, user_id)


def set_scores(game_id, rows) -> None:
    """Several scores at once. The caller has checked ownership and values."""
    with get_db() as conn:
        _upsert_scores(conn.cursor(), game_id, rows)
        conn.commit()


def edit_scorecard(game: dict, *, name=None, holes=None, add_players=(), renames=()) -> None:
    """Change a game without disturbing scores that stay. The caller has
    checked ownership, names and limits. renames: [(old, new)]"""
    gid, old_holes, new_holes = game["id"], game["holes"], holes or game["holes"]
    with get_db() as conn:
        cursor = conn.cursor()
        if name or new_holes != old_holes:
            cursor.execute("UPDATE games SET name = ?, holes = ? WHERE id = ?",
                           (name or game["name"], new_holes, gid))
        if new_holes < old_holes:
            cursor.execute("DELETE FROM scores WHERE game_id = ? AND hole_number >= ?", (gid, new_holes))
        for old, new in renames:
            for table in ("game_players", "scores"):
                cursor.execute(f"UPDATE {table} SET player_name = ? WHERE game_id = ? AND player_name = ?",
                               (new, gid, old))
        blank = []
        if new_holes > old_holes:
            renamed = dict(renames)
            blank += [(renamed.get(p, p), h, None) for p in game["players"] for h in range(old_holes, new_holes)]
        if add_players:
            start = len(game["players"])
            cursor.execute(
                "INSERT INTO game_players (game_id, player_name, position) VALUES "
                + ", ".join("(?, ?, ?)" for _ in add_players),
                [v for i, p in enumerate(add_players) for v in (gid, p, start + i)]
            )
            blank += [(p, h, None) for p in add_players for h in range(new_holes)]
        if blank:
            _upsert_scores(cursor, gid, blank)
        conn.commit()


def ratings_for_places(place_ids) -> dict:
    """{place_id: (average, count)} for the places that have ratings."""
    if not place_ids:
        return {}
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT place_id, AVG(stars), COUNT(*) FROM place_ratings WHERE place_id IN ("
            + ",".join("?" for _ in place_ids) + ") GROUP BY place_id", list(place_ids))
        return {pid: (round(float(avg), 1), int(n)) for pid, avg, n in cursor.fetchall()}
