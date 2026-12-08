import { bad } from './http.js';

/**
 * Limpia y valida el body según un esquema simple.
 * schema: { campo: { type: 'text'|'number'|'int'|'date'|'bool'|'enum', required?, values?, label? } }
 * partial=true (para updates): solo procesa los campos presentes.
 */
export function clean(body = {}, schema, { partial = false } = {}) {
  const out = {};
  for (const [key, def] of Object.entries(schema)) {
    const label = def.label || key;
    const present = Object.prototype.hasOwnProperty.call(body, key);
    if (partial && !present) continue;

    let v = body[key];
    if (typeof v === 'string') v = v.trim();
    if (v === '' || v === undefined) v = null;

    if (v === null) {
      if (def.required) throw bad(`El campo "${label}" es obligatorio.`);
      if (def.default !== undefined) v = def.default;
      out[key] = v;
      continue;
    }

    switch (def.type) {
      case 'number': {
        const n = Number(v);
        if (!Number.isFinite(n)) throw bad(`"${label}" debe ser un número.`);
        if (def.min !== undefined && n < def.min) throw bad(`"${label}" debe ser mayor o igual a ${def.min}.`);
        if (def.positive && n <= 0) throw bad(`"${label}" debe ser mayor a 0.`);
        v = n;
        break;
      }
      case 'int': {
        const n = Number(v);
        if (!Number.isInteger(n)) throw bad(`"${label}" no es válido.`);
        v = n;
        break;
      }
      case 'date': {
        const s = String(v).slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(s).getTime())) throw bad(`"${label}" no es una fecha válida.`);
        v = s;
        break;
      }
      case 'bool':
        v = v === true || v === 'true' || v === 1;
        break;
      case 'enum':
        if (!def.values.includes(v)) throw bad(`"${label}" debe ser uno de: ${def.values.join(', ')}.`);
        break;
      default:
        v = String(v);
    }
    out[key] = v;
  }
  return out;
}

export const toId = (v, label = 'id') => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad(`${label} inválido.`);
  return n;
};

/** Normaliza una lista de items [{material_id, cantidad, ...}] y une repetidos. */
export function cleanItems(items, { withPrice = false } = {}) {
  if (!Array.isArray(items) || items.length === 0) throw bad('Agregá al menos un material.');
  const map = new Map();
  for (const it of items) {
    const material_id = toId(it.material_id, 'Material');
    const cantidad = Number(it.cantidad);
    if (!Number.isFinite(cantidad) || cantidad <= 0) throw bad('Todas las cantidades deben ser mayores a 0.');
    const precio = withPrice ? Number(it.precio_unitario || 0) : 0;
    if (withPrice && (!Number.isFinite(precio) || precio < 0)) throw bad('Precio unitario inválido.');
    const prev = map.get(material_id);
    if (prev) prev.cantidad += cantidad;
    else map.set(material_id, { material_id, cantidad, precio_unitario: precio });
  }
  return [...map.values()];
}
