// userLocation.js — live user location (Geolocation API + Leaflet)
//
// Usage (non-module script):
//   initUserLocation(map, campusView)
//
// Exposed as:
//   window.initUserLocation

(function attachUserLocationModule(global) {
  'use strict';

  const DEFAULT_WATCH_OPTIONS = {
    enableHighAccuracy: true,
    maximumAge: 0,
    timeout: 30000,
  };

  function ensureLeaflet() {
    if (!global.L) return null;
    return global.L;
  }

  /**
   * Initialize live user location tracking.
   *
   * - Uses watchPosition() for continuous updates
   * - Creates marker once and updates with setLatLng()
   * - Optionally draws accuracy circle
   *
   * @param {L.Map} map Leaflet map instance
   * @param {{center: L.LatLngExpression, zoom: number}} campusView Default campus overview
   * @returns {{ stop: () => void } | null}
   */
  function initUserLocation(map, campusView = {}) {
    const L = ensureLeaflet();
    if (!L || !map) return null;

    const campusCenter = campusView.center ?? map.getCenter();
    const campusZoom = campusView.zoom ?? map.getZoom();
    const canLocate = 'geolocation' in navigator && !!navigator.geolocation;
    let watchId = null;
    let campusMode = true;
    let pendingRecenter = false;
    let locationUnavailable = false;
    let locationMessage = null;
    let marker = null;
    let accuracyCircle = null;
    let proximityNotifier = null;
    let smoothLat = null;
    let smoothLng = null;
    const SMOOTH_ALPHA = 0.25; // lower = smoother but laggier, 0.25 is good balance
    const MIN_MOVE_METERS = 3; // ignore updates smaller than this
    const MAX_ACCURACY_METERS = 200; // reject if GPS accuracy is worse than this

    global.__CNS_userLocation = global.__CNS_userLocation || {
      lat: null,
      lng: null,
      accuracy: null,
      updatedAt: null,
    };

    if (typeof global.initProximityNotifier === 'function') {
      proximityNotifier = global.initProximityNotifier({
        getLang: () => (global.__CNS_getLang ? global.__CNS_getLang() : 'en'),
        thresholdMeters: 40,
      });
    }

    // Recenter button — matches Leaflet zoom control style
    const recenterBtn = document.createElement('button');
    recenterBtn.type = 'button';
    recenterBtn.id = 'recenter-btn';
    recenterBtn.setAttribute('aria-label', 'Center on my location');
    recenterBtn.title = 'My location';
    recenterBtn.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
           stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
           aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="7"/>
        <path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>
        <circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/>
      </svg>`;
    recenterBtn.className = 'leaflet-control-recenter';

    const campusBtn = document.createElement('button');
    campusBtn.type = 'button';
    campusBtn.id = 'campus-view-btn';
    campusBtn.setAttribute('aria-label', 'Campus view');
    campusBtn.title = 'Campus view';
    campusBtn.className = 'leaflet-control-recenter leaflet-control-campus';
    campusBtn.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
           stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
           stroke-linejoin="round" aria-hidden="true" focusable="false">
        <path d="M3 10.5 12 3l9 7.5M5.5 9v11h13V9M10 20v-6h4v6"/>
      </svg>`;

    function showLocationStatus(message) {
      if (!locationMessage) {
        locationMessage = document.createElement('div');
        locationMessage.className = 'user-location-message';
        locationMessage.setAttribute('role', 'status');
        document.body.appendChild(locationMessage);
      }
      locationMessage.textContent = message;
    }

    function clearLocationStatus() {
      if (locationMessage) {
        locationMessage.remove();
        locationMessage = null;
      }
    }

    function setCampusMode(active) {
      campusMode = active;
      campusBtn.setAttribute('aria-pressed', String(active));
      recenterBtn.setAttribute('aria-pressed', String(!active));
      if (active) {
        pendingRecenter = false;
        clearLocationStatus();
      }
    }

    function flyToLiveLocation(lat, lng) {
      pendingRecenter = false;
      clearLocationStatus();
      map.flyTo([lat, lng], 18, { duration: 0.8 });
    }

    recenterBtn.addEventListener('click', function () {
      setCampusMode(false);
      const loc = global.__CNS_userLocation;
      if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng)) {
        flyToLiveLocation(loc.lat, loc.lng);
      } else if (canLocate) {
        pendingRecenter = true;
        showLocationStatus(locationUnavailable
          ? 'Location unavailable. Please ensure GPS is enabled.'
          : 'Waiting for GPS location…');
      } else {
        showLocationStatus('Location unavailable. Please ensure GPS is enabled.');
      }
    });

    campusBtn.addEventListener('click', function () {
      setCampusMode(true);
      map.flyTo(campusCenter, campusZoom, { duration: 0.8 });
    });

    // Place both camera controls in the existing Leaflet zoom container.
    const zoomContainer = document.querySelector('.leaflet-control-zoom');
    if (zoomContainer) zoomContainer.append(recenterBtn, campusBtn);
    setCampusMode(true);

    function ensureMarker(latlng) {
      if (marker) return marker;

      const icon = L.divIcon({
        className: 'user-location-marker',
        html:
          '<div class="user-location-dot" aria-hidden="true">' +
          '  <div class="user-location-pulse" aria-hidden="true"></div>' +
          '</div>',
        iconSize: [18, 18],
        iconAnchor: [9, 9],
      });

      marker = L.marker(latlng, {
        icon,
        interactive: false,
        keyboard: false,
        zIndexOffset: 2000,
      }).addTo(map);

      return marker;
    }

    function ensureAccuracyCircle(latlng, accuracyMeters) {
      if (!Number.isFinite(accuracyMeters) || accuracyMeters <= 0) return null;

      if (!accuracyCircle) {
        accuracyCircle = L.circle(latlng, {
          radius: accuracyMeters,
          color: '#1a73e8',
          weight: 1,
          opacity: 0.6,
          fillColor: '#1a73e8',
          fillOpacity: 0.12,
          interactive: false,
        }).addTo(map);
      } else {
        accuracyCircle.setLatLng(latlng);
        accuracyCircle.setRadius(accuracyMeters);
      }

      return accuracyCircle;
    }

    function onPosition(pos) {
      const c = pos && pos.coords ? pos.coords : null;
      if (!c || typeof c.latitude !== 'number' || typeof c.longitude !== 'number') return;

      // Reject low-accuracy readings (GPS noise)
      if (Number.isFinite(c.accuracy) && c.accuracy > MAX_ACCURACY_METERS) return;
      locationUnavailable = false;

      // Exponential moving average smoothing — reduces GPS noise/jitter
      if (smoothLat === null) {
        smoothLat = c.latitude;
        smoothLng = c.longitude;
      } else {
        smoothLat = smoothLat + SMOOTH_ALPHA * (c.latitude - smoothLat);
        smoothLng = smoothLng + SMOOTH_ALPHA * (c.longitude - smoothLng);
      }
      const smoothedLat = smoothLat;
      const smoothedLng = smoothLng;

      // Dead zone - don't update if movement is smaller than GPS noise floor
      const lastLat = global.__CNS_userLocation?.lat;
      const lastLng = global.__CNS_userLocation?.lng;
      const haversineFn = global.__CNS_haversine || haversine;
      if (
        Number.isFinite(lastLat) && Number.isFinite(lastLng) &&
        haversineFn(smoothedLat, smoothedLng, lastLat, lastLng) < MIN_MOVE_METERS
      ) {
        // Position hasn't meaningfully changed - skip update, prevent drift
        if (global.isNavigating && typeof global.updateLiveNavigation === 'function') {
          global.updateLiveNavigation();
        }
        return;
      }

      const latlng = [smoothedLat, smoothedLng];

      // Building polygon lock — if user is inside a known building polygon,
      // keep the displayed dot inside the polygon boundary.
      // Uses isInsideBuilding from routing.js (loaded before userLocation.js).
      let displayLat = smoothedLat;
      let displayLng = smoothedLng;

      if (
        typeof isInsideBuilding === 'function' &&
        Array.isArray(window.buildingPolygons) &&
        window.buildingPolygons.length > 0
      ) {
        // Raw GPS is inside a building — good, keep as is.
        // Raw GPS is outside but was inside before — could be GPS drift.
        // We keep raw coords; polygon lock only prevents dot from
        // floating FAR outside during indoor use.
        const insideNow = isInsideBuilding(smoothedLat, smoothedLng);
        const lastLat = window.__CNS_userLocation?.lat;
        const lastLng = window.__CNS_userLocation?.lng;

        if (
          !insideNow &&
          Number.isFinite(lastLat) &&
          Number.isFinite(lastLng) &&
          isInsideBuilding(lastLat, lastLng)
        ) {
          // Previous fix was indoor, new fix jumped outside.
          // Check if jump distance is suspiciously large (> 20m = GPS drift).
          const haversine = window.__CNS_haversine || function(a,b,c,d){ return 0; };
          const jumpDist = haversine(lastLat, lastLng, smoothedLat, smoothedLng);
          if (jumpDist > 20) {
            // Reject the jump — hold last known good indoor position.
            displayLat = lastLat;
            displayLng = lastLng;
          }
        }
      }

      const displayLatlng = [displayLat, displayLng];

      global.__CNS_userLocation = {
        lat: c.latitude,
        lng: c.longitude,
        accuracy: c.accuracy,
        updatedAt: Date.now(),
      };
      global.userLat = smoothedLat;
      global.userLng = smoothedLng;

      ensureMarker(displayLatlng).setLatLng(displayLatlng);
      ensureAccuracyCircle(displayLatlng, c.accuracy);
      // Proximity detection (only on live updates)
      if (proximityNotifier && typeof proximityNotifier.update === 'function') {
        const locations =
          global.__CNS_getLocations && typeof global.__CNS_getLocations === 'function'
            ? global.__CNS_getLocations()
            : (global.CAMPUS_LOCATIONS || []);
        proximityNotifier.update(smoothedLat, smoothedLng, locations);
      }

      // A location update only moves the camera for an outstanding user request.
      if (!campusMode && pendingRecenter) {
        flyToLiveLocation(c.latitude, c.longitude);
      }

      if (global.isNavigating && typeof global.updateLiveNavigation === 'function') {
        global.updateLiveNavigation();
      }
    }

    function onError(err) {
      locationUnavailable = true;
      console.warn('Location unavailable:', err && err.code);
      if (!campusMode && pendingRecenter) {
        showLocationStatus('Location unavailable. Please ensure GPS is enabled.');
      }
      if (proximityNotifier && typeof proximityNotifier.hide === 'function') {
        proximityNotifier.hide();
      }
    }

    if (!canLocate) {
      console.warn('Location unavailable:', 0);
      return null;
    }

    try {
      watchId = navigator.geolocation.watchPosition(onPosition, onError, DEFAULT_WATCH_OPTIONS);
    } catch (err) {
      onError(err);
      return null;
    }

    return {
      stop() {
        if (typeof watchId === 'number') {
          try {
            navigator.geolocation.clearWatch(watchId);
          } catch (_) { }
        }
        watchId = null;
        pendingRecenter = false;
        clearLocationStatus();
        smoothLat = null;
        smoothLng = null;

        if (marker) {
          try { marker.remove(); } catch (_) { }
          marker = null;
        }
        if (accuracyCircle) {
          try { accuracyCircle.remove(); } catch (_) { }
          accuracyCircle = null;
        }
        global.__CNS_userLocation = {
          lat: null,
          lng: null,
          accuracy: null,
          updatedAt: null,
        };
        global.userLat = null;
        global.userLng = null;
        if (proximityNotifier && typeof proximityNotifier.hide === 'function') {
          proximityNotifier.hide();
        }
      },
    };
  }

  // "Export" for this no-build setup.
  global.initUserLocation = initUserLocation;
})(window);
