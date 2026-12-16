import timezoneAt from 'tz-lookup';

export function validTimezone(zone) {
  if (typeof zone !== 'string' || !zone || zone.length > 60) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function placeTimezone(place) {
  if (!place) return '';
  if (validTimezone(place.timezone)) return place.timezone;
  const { lat, lng } = place;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return '';
  const zone = timezoneAt(lat, lng);
  return validTimezone(zone) ? zone : '';
}
