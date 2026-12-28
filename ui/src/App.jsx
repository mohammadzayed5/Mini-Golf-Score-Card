//Let me map URL paths to REACT
import { Routes, Route, useLocation, useNavigate } from 'react-router-dom'
import {lazy, Suspense, useEffect} from 'react' //This is adding lazy and suspense, so that files will only load while needed
import TabLayout from './layouts/TabLayout.jsx'
import ProtectedRoute from './components/ProtectedRoute.jsx'
import { AdMobProvider } from './contexts/AdMobContext.jsx'
import { getActiveGame, playPath } from './lib/activeGame.js'
//Different Pages
const Home = lazy(() => import('./pages/Home.jsx'))
const Play = lazy(() => import('./pages/Play.jsx'))
const Players = lazy(() => import('./pages/Players.jsx'))
const History = lazy(() => import('./pages/History.jsx'))
const Courses = lazy(() => import('./pages/Courses.jsx'))
const PlayerSelect = lazy(() => import('./pages/playerSelect.jsx'))
const Results = lazy(() => import('./pages/Results.jsx'))
const JoinGame = lazy(() => import('./pages/JoinGame.jsx'))
const CourseLeaderboard = lazy(() => import('./pages/CourseLeaderboard.jsx'))
const DailyGame = lazy(() => import('./pages/DailyGame.jsx'))
// Content Pages
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy.jsx'))
const TermsOfService = lazy(() => import('./pages/TermsOfService.jsx'))
const About = lazy(() => import('./pages/About.jsx'))
const Contact = lazy(() => import('./pages/Contact.jsx'))
const Help = lazy(() => import('./pages/Help.jsx'))
const AccountSettings = lazy(() => import('./pages/AccountSettings.jsx'))
const ConnectAssistant = lazy(() => import('./pages/ConnectAssistant.jsx'))

//Only once per app launch (StrictMode runs effects twice in dev)
let checkedResume = false;

//Reopen the game that was in progress when the app was closed. Only from the
//Home screen, so a deep link or a reload on another page is left alone.
function ResumeActiveGame() {
  const navigate = useNavigate();
  const { pathname } = useLocation();

  useEffect(() => {
    if (checkedResume) return;
    checkedResume = true;
    if (pathname !== '/') return;
    (async () => {
      try {
        const active = await getActiveGame();
        if (active) navigate(playPath(active));
      } catch (e) {
        console.warn('Could not check for a game in progress:', e);
      }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}

//#root is the scroll container (see index.css), and it outlives page changes,
//so start every new screen at the top.
function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    const root = document.getElementById('root');
    if (root) root.scrollTop = 0;
  }, [pathname]);
  return null;
}

export default function App() {
  return (
    <AdMobProvider>
      <ResumeActiveGame />
      <ScrollToTop />
      <Suspense fallback ={<div>Loading ... </div>}>
        <Routes>
              {/*All routes inside TabLayout will show the bottom Navigation Bar */}
            <Route element={<TabLayout />}>
              <Route path="/" element={<Home />} />
              <Route path="/players" element={
                <ProtectedRoute redirectTo="/players">
                  <Players />
                </ProtectedRoute>
              } />
              <Route path="/history" element={
                <ProtectedRoute redirectTo="/history">
                  <History />
                </ProtectedRoute>
              } />
              <Route path="/courses" element={<Courses />} />
              <Route path="/playerSelect" element={<PlayerSelect />} />
              {/* Content Pages */}
              <Route path="/privacy" element={<PrivacyPolicy />} />
              <Route path="/terms" element={<TermsOfService />} />
              <Route path="/about" element={<About />} />
              <Route path="/contact" element={<Contact />} />
              <Route path="/help" element={<Help />} />
              <Route path="/account-settings" element={
                <ProtectedRoute redirectTo="/account-settings">
                  <AccountSettings />
                </ProtectedRoute>
              } />
            </Route>
            {/*Play is outside layout so the navigation bar doesn't overlay scoreboard.
              If I move this above inside of TabLayout then the bar will be visible on Play too */}
            <Route path="/play/:id" element={<Play />} />
            <Route path="/results/:id" element={<Results />} />
            <Route path="/join" element={<JoinGame />} />
            <Route path="/join/:code" element={<JoinGame />} />
            {/* Splat, not /course/:placeId/leaderboard: the encoded place id has a %2F the router may decode */}
            <Route path="/course/*" element={<CourseLeaderboard />} />
            <Route path="/daily" element={<DailyGame />} />
            {/* Claude, ChatGPT and others send people here to approve access */}
            <Route path="/connect" element={<ConnectAssistant />} />
          </Routes>
        </Suspense>
    </AdMobProvider>
  );
}
