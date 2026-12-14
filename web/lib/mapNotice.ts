import type L from 'leaflet';

// "Data unavailable" notes that sit over the map when one of its data files doesn't load. Leaflet
// owns the map container, so the note is a plain DOM node like the map's own controls.

const shown = new WeakMap<L.Map, Set<string>>();

/**
 * Shows a note over the map, once per message, saying which layer has no data
 * @param map     the map to put the note on
 * @param message what is unavailable, in the rider's terms
 */
export function showMapDataNotice(map: L.Map, message: string): void {
  const container = map?.getContainer();
  if (!container) return;
  let messages = shown.get(map);
  if (!messages) {
    messages = new Set();
    shown.set(map, messages);
  }
  if (messages.has(message)) return;
  messages.add(message);

  let node = container.querySelector<HTMLElement>('.map-data-notice');
  if (!node) {
    node = document.createElement('div');
    node.className = 'map-data-notice';
    node.setAttribute('role', 'status');
    container.appendChild(node);
  }
  const line = document.createElement('p');
  line.textContent = message;
  node.appendChild(line);
  node.hidden = false;
}
