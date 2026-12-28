// Leaflet map of nearby mini golf courses (OpenStreetMap tiles).
// Fixed height, and its own gesture area: Leaflet's touch-action:none on the
// container means a finger on the map pans the map, a finger anywhere else
// scrolls #root, and the two never fight.
import { useEffect, useMemo, useRef } from 'react';
import { MapContainer, TileLayer, Marker, CircleMarker, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './NearbyCourses.css';

const pinIcon = (selected) =>
    L.divIcon({
        className: 'mg-pin-wrap',
        html: `<span class="mg-pin${selected ? ' is-selected' : ''}"><span class="mg-pin-flag">⛳</span></span>`,
        iconSize: [34, 42],
        iconAnchor: [17, 40],
    });

function Recenter({ center, courses }) {
    const map = useMap();
    const key = `${center.lat},${center.lon}:${courses.length}`;
    const lastKey = useRef(null);
    useEffect(() => {
        if (lastKey.current === key) return;
        lastKey.current = key;
        if (courses.length) {
            const nearest = courses.slice(0, 8).map(c => [c.lat, c.lon]);
            const bounds = L.latLngBounds([[center.lat, center.lon], ...nearest]);
            map.fitBounds(bounds, { padding: [30, 30], maxZoom: 13 });
        } else {
            map.setView([center.lat, center.lon], 11);
        }
    }, [key, courses, center.lat, center.lon, map]);
    return null;
}

function MoveWatcher({ onMoved }) {
    const timer = useRef(null);
    useMapEvents({
        moveend(e) {
            // Debounced: only report once the user has stopped panning.
            clearTimeout(timer.current);
            const c = e.target.getCenter();
            timer.current = setTimeout(() => onMoved({ lat: c.lat, lon: c.lng }), 600);
        },
    });
    useEffect(() => () => clearTimeout(timer.current), []);
    return null;
}

export default function CourseMap({ center, userLocation, courses, selectedId, onSelect, onMoved }) {
    const icons = useMemo(() => ({ normal: pinIcon(false), selected: pinIcon(true) }), []);

    return (
        <div className="mg-map" aria-label="Map of nearby mini golf courses">
            <MapContainer
                center={[center.lat, center.lon]}
                zoom={11}
                scrollWheelZoom={false}
                className="mg-map-inner"
                attributionControl={true}
            >
                <TileLayer
                    url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
                    maxZoom={19}
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors'
                />
                <Recenter center={center} courses={courses} />
                {onMoved && <MoveWatcher onMoved={onMoved} />}
                {userLocation && (
                    <CircleMarker
                        center={[userLocation.lat, userLocation.lon]}
                        radius={7}
                        pathOptions={{ color: '#fff', weight: 2, fillColor: '#3b82f6', fillOpacity: 1 }}
                    />
                )}
                {courses.map(c => (
                    <Marker
                        key={c.place_id}
                        position={[c.lat, c.lon]}
                        icon={c.place_id === selectedId ? icons.selected : icons.normal}
                        zIndexOffset={c.place_id === selectedId ? 1000 : 0}
                        eventHandlers={{ click: () => onSelect(c) }}
                        title={c.name || 'Mini golf course'}
                        keyboard={true}
                    />
                ))}
            </MapContainer>
        </div>
    );
}
