import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

// Initial fallback only. Use the Locate me control to centre on the actual office.
const DEFAULT_CENTER = [28.4595, 77.0266];

const SATELLITE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const STREET_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';

export default function BoundaryMap({ geojson, editable = false, onChange, resetSignal = 0 }) {
  const host = useRef(null);
  const mapRef = useRef(null);
  const drawnRef = useRef(null);
  const savedRef = useRef(null);
  const pointsRef = useRef([]);
  const callbackRef = useRef(onChange);
  const layersRef = useRef({});
  const [baseMap, setBaseMap] = useState('satellite');
  const baseMapRef = useRef('satellite');
  baseMapRef.current = baseMap;
  const [locating, setLocating] = useState(false);
  const [locationMessage, setLocationMessage] = useState('');
  callbackRef.current = onChange;

  useEffect(() => {
    if (!host.current || mapRef.current) return;

    const map = L.map(host.current, {
      zoomControl: true,
      preferCanvas: true,
      maxZoom: 19,
    }).setView(DEFAULT_CENTER, 17);

    const satellite = L.tileLayer(SATELLITE_URL, {
      maxZoom: 19,
      attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    });
    const street = L.tileLayer(STREET_URL, {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
    });

    (baseMapRef.current === 'satellite' ? satellite : street).addTo(map);
    layersRef.current = { satellite, street };
    savedRef.current = L.featureGroup().addTo(map);
    drawnRef.current = L.featureGroup().addTo(map);
    mapRef.current = map;

    function drawDraft() {
      drawnRef.current.clearLayers();
      pointsRef.current.forEach((point, index) => {
        L.circleMarker(point, {
          radius: 6,
          color: '#1d4ed8',
          weight: 2,
          fillColor: '#ffffff',
          fillOpacity: 1,
        }).bindTooltip(`Point ${index + 1}`).addTo(drawnRef.current);
      });
      if (pointsRef.current.length >= 3) {
        L.polygon(pointsRef.current, {
          color: '#1d4ed8',
          weight: 3,
          fillColor: '#60a5fa',
          fillOpacity: 0.28,
        }).addTo(drawnRef.current);
      }
      callbackRef.current?.(pointsRef.current.map(([lat, lng]) => [lng, lat]));
    }

    map.on('click', (event) => {
      if (!editable) return;
      pointsRef.current = [...pointsRef.current, [event.latlng.lat, event.latlng.lng]];
      drawDraft();
    });

    // Correct Leaflet's map size if the panel becomes visible after navigation.
    window.setTimeout(() => map.invalidateSize(), 100);

    return () => {
      map.remove();
      mapRef.current = null;
      drawnRef.current = null;
      savedRef.current = null;
      layersRef.current = {};
    };
  }, [editable]);

  useEffect(() => {
    const map = mapRef.current;
    const layers = layersRef.current;
    if (!map || !layers.satellite || !layers.street) return;
    Object.values(layers).forEach((layer) => {
      if (map.hasLayer(layer)) map.removeLayer(layer);
    });
    (baseMap === 'satellite' ? layers.satellite : layers.street).addTo(map);
    // Keep polygon/markers above the selected basemap.
    savedRef.current?.bringToFront();
    drawnRef.current?.bringToFront();
  }, [baseMap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // Keep the previously saved boundary visible as a reference while the
    // administrator draws a replacement polygon.
    savedRef.current?.clearLayers();
    if (geojson?.coordinates?.[0]?.length) {
      const savedLatLngs = geojson.coordinates[0].map(([lng, lat]) => [lat, lng]);
      const savedPolygon = L.polygon(savedLatLngs, {
        color: '#059669',
        fillColor: '#34d399',
        fillOpacity: 0.12,
        weight: 3,
        dashArray: '7 5',
      }).bindTooltip('Currently saved office boundary').addTo(savedRef.current);
      if (!editable) map.fitBounds(savedPolygon.getBounds(), { padding: [28, 28] });
      else if (pointsRef.current.length === 0) map.fitBounds(savedPolygon.getBounds(), { padding: [28, 28] });
    }

    if (editable) {
      pointsRef.current = [];
      drawnRef.current?.clearLayers();
      callbackRef.current?.([]);
    } else {
      drawnRef.current?.clearLayers();
    }
    window.setTimeout(() => map.invalidateSize(), 100);
  }, [geojson, editable, resetSignal]);

  function locateMe() {
    if (!navigator.geolocation) {
      setLocationMessage('This browser does not support location access.');
      return;
    }
    setLocating(true);
    setLocationMessage('Getting your current location…');
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        mapRef.current?.setView([latitude, longitude], 19, { animate: true });
        setLocationMessage(`Map centred on your location (reported accuracy ±${Math.round(accuracy)} m).`);
        setLocating(false);
      },
      (error) => {
        const messages = {
          1: 'Location permission was denied. Allow location access in your browser and retry.',
          2: 'Your location is currently unavailable. Try outdoors or enable device location.',
          3: 'Location request timed out. Please try again.',
        };
        setLocationMessage(messages[error.code] || 'Could not get your location. Please try again.');
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  }

  return (
    <div style={{ position: 'relative' }}>
      <div ref={host} className="map" />
      <div style={{
        position: 'absolute', top: 12, right: 12, zIndex: 450,
        display: 'flex', flexWrap: 'wrap', gap: 7, justifyContent: 'flex-end',
        maxWidth: 'calc(100% - 24px)',
      }}>
        <div style={{ display: 'flex', background: '#fff', padding: 4, borderRadius: 9, boxShadow: '0 2px 10px #0f172a30', gap: 3 }}>
          <button type="button" onClick={() => setBaseMap('satellite')} style={mapButton(baseMap === 'satellite')}>Satellite</button>
          <button type="button" onClick={() => setBaseMap('street')} style={mapButton(baseMap === 'street')}>Street</button>
        </div>
        <button type="button" onClick={locateMe} disabled={locating} style={{
          ...mapButton(false), background: '#fff', boxShadow: '0 2px 10px #0f172a30',
        }}>{locating ? 'Locating…' : 'Locate me'}</button>
      </div>
      {locationMessage && <div role="status" style={{
        position: 'absolute', left: 12, bottom: 12, zIndex: 450,
        maxWidth: 'min(420px, calc(100% - 24px))', padding: '8px 11px',
        borderRadius: 8, background: '#fff', color: '#263247',
        boxShadow: '0 2px 10px #0f172a30', fontSize: 11, lineHeight: 1.4,
      }}>{locationMessage}</div>}
    </div>
  );
}

function mapButton(active) {
  return {
    border: active ? '1px solid #0d9b70' : '1px solid #dbe2ea',
    background: active ? '#eaf8f1' : '#fff',
    color: active ? '#087f5b' : '#344054',
    borderRadius: 7,
    padding: '8px 10px',
    fontSize: 11,
    fontWeight: 700,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}
