// ------------------------------------------------------------
// Manda el pedido a la bandeja de Ventas del panel (vía /api/pedido, que
// guarda la clave del lado del servidor). Es un respaldo del WhatsApp: si
// falla, la compra sigue igual.
// ------------------------------------------------------------

/** Las promos y los productos de otra línea no son del catálogo del panel. */
const esDelPanel = (i) => !i.catalog && !String(i.id).startsWith('promo-')

export async function enviarAlPanel({ items, customer, isWholesale, total, envio, pago }) {
  const body = JSON.stringify({
    referencia: `web-${crypto.randomUUID()}`,
    cliente: {
      nombre: customer.name,
      telefono: customer.phone,
      email: customer.email,
      dni: customer.dni,
      direccion: [customer.address, customer.city, customer.province, customer.cp && `CP ${customer.cp}`].filter(Boolean).join(', '),
    },
    mayorista: isWholesale,
    total, envio, pago,
    items: items.map((i) => ({
      sku: esDelPanel(i) ? String(i.sku || i.id) : null,
      nombre: i.name,
      cantidad: i.qty,
      precio: isWholesale ? i.wholesalePrice : i.price,
    })),
  })
  // La misma referencia en los reintentos: el panel no duplica el pedido.
  for (let intento = 0; intento < 3; intento++) {
    try {
      const r = await fetch('/api/pedido', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true })
      if (r.ok || (r.status < 500 && r.status !== 429) || r.status === 503) return r.ok
    } catch { /* sin conexión: se reintenta */ }
    await new Promise((ok) => setTimeout(ok, 1500 * (intento + 1)))
  }
  return false
}
