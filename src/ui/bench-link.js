/**
 * One bench row in a share link: `champion:items:runes[:maxOrder]`.
 *
 * Items keep their slot positions, so an empty slot is an empty field between
 * commas. The max order is left off for the even spread, which keeps links
 * made before the option existed decoding to exactly what they meant.
 *
 * Decoding checks shape only; whether an id names a real item or rune is the
 * page's call, since only it holds the dataset.
 */
import { normalizeMaxOrder } from '../engine/constants.js';

export function encodeBenchRow(row) {
  const fields = [
    row.champion,
    (row.items ?? []).map((i) => i ?? '').join(','),
    (row.runes ?? []).join(','),
  ];
  const order = maxOrderKey(row.maxOrder);
  if (order) fields.push(order);
  return fields.join(':');
}

export function decodeBenchRow(chunk) {
  const [champion = '', items = '', runes = '', order = ''] = String(chunk).split(':');
  return {
    champion,
    items: items.split(',').map((x) => (x === '' ? null : Number(x))),
    runes: runes.split(',').filter(Boolean).map(Number),
    maxOrder: maxOrderKey(order),
  };
}

/** A max order as its three-letter key ('wqe'), or '' for none or anything unreadable. */
export function maxOrderKey(order) {
  try { return normalizeMaxOrder(order)?.join('') ?? ''; } catch { return ''; }
}
