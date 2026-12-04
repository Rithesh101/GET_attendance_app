// Collect multiple fresh browser location updates and keep the most accurate
// reading. A single getCurrentPosition() call often returns a coarse first fix.
export function getFreshPosition({ targetAccuracy = 15, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('This browser does not support location services. Use a smartphone browser with location enabled.'));
      return;
    }

    let watchId = null;
    let timerId = null;
    let best = null;
    let settled = false;

    const cleanup = () => {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      if (timerId !== null) window.clearTimeout(timerId);
    };
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };

    timerId = window.setTimeout(() => {
      if (best && best.accuracy <= Number(targetAccuracy)) {
        finish(resolve, best);
      } else if (best) {
        finish(reject, new Error(
          `The best location after ${Math.round(timeoutMs / 1000)} seconds was still ±${Math.round(best.accuracy)} m; your office setting requires ±${Number(targetAccuracy)} m or better. Try on an Android/iPhone with Precise Location enabled, outdoors or near a clear window. A desktop/laptop may not have GPS hardware.`,
        ));
      } else {
        finish(reject, new Error('Could not obtain a fresh location. Turn on device location services, allow precise location for this site, and retry.'));
      }
    }, timeoutMs);

    watchId = navigator.geolocation.watchPosition(
      (position) => {
        const ageMs = Math.abs(Date.now() - position.timestamp);
        const accuracy = Number(position.coords.accuracy);
        if (ageMs > 45000 || !Number.isFinite(accuracy) || accuracy <= 0) return;

        if (!best || accuracy < best.accuracy) {
          best = {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            accuracy,
            capturedAt: new Date(position.timestamp).toISOString(),
          };
        }

        // Stop early only after the browser has a fix good enough for the
        // configured office threshold. Otherwise continue collecting updates.
        if (best.accuracy <= Number(targetAccuracy)) finish(resolve, best);
      },
      (error) => {
        if (error.code === 1) {
          finish(reject, new Error('Location permission was denied. Allow precise location access for this site and retry.'));
        } else if (error.code === 3 && !best) {
          finish(reject, new Error('Location request timed out before a GPS reading was available. Enable location services and retry.'));
        }
        // Position-unavailable errors can be temporary; keep listening until
        // the overall timer expires in case the device obtains a better fix.
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs },
    );
  });
}
