/**
 * Recibe el pedido del carrito y lo carga en la bandeja de Ventas del panel.
 * La clave del canal vive acá, en el servidor: nunca llega al navegador.
 *
 * Variables (Netlify → Environment variables):
 *   PANEL_PEDIDOS_KEY  clave creada en el panel: Ventas → Canales
 *   VITE_CATALOG_API_URL  dirección del panel (ya configurada)
 *
 * Sin la clave responde 503 y la tienda sigue funcionando por WhatsApp.
 */
export const config = {
  path: '/api/pedido',
  method: 'POST',
  // Como mucho 10 pedidos por minuto desde la misma conexión.
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
}

const json = (body, status = 200) => Response.json(body, { status })
const texto = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max)
const pesos = (n) => `$${Math.round(Number(n) || 0).toLocaleString('es-AR')}`

/** Arma lo que espera el panel. Lo que no está en su catálogo (promos, otra línea) va en las notas. */
export function armarPedido(b) {
  const items = new Map()
  const aparte = []
  for (const i of b.items) {
    const cantidad = Math.floor(Number(i?.cantidad))
    if (!(cantidad > 0 && cantidad <= 10000)) continue
    const sku = texto(i.sku, 100)
    if (sku) items.set(sku, (items.get(sku) ?? 0) + cantidad)
    else aparte.push(`${cantidad} x ${texto(i.nombre, 90)} (${pesos(i.precio)} c/u)`)
  }
  const c = b.cliente ?? {}
  const notas = (extra = []) =>
    [
      b.mayorista ? 'CLIENTE MAYORISTA: revisar el nivel de precio.' : null,
      aparte.length || extra.length ? `AGREGAR A MANO: ${[...aparte, ...extra].join('; ')}` : null,
      `Total mostrado en la web: ${pesos(b.total)}`,
      b.envio ? `Envío: ${texto(b.envio, 80)}` : null,
      b.pago ? `Pago: ${texto(b.pago, 40)}` : null,
      c.dni ? `DNI/CUIT: ${texto(c.dni, 20)}` : null,
    ].filter(Boolean).join('\n').slice(0, 1000)
  return {
    items,
    notas,
    base: {
      referencia: texto(b.referencia, 60),
      cliente: {
        nombre: texto(c.nombre, 200),
        telefono: texto(c.telefono, 50),
        email: texto(c.email, 200),
        direccion: texto(c.direccion, 300),
      },
    },
  }
}

export default async function handler(req) {
  const clave = process.env.PANEL_PEDIDOS_KEY
  const panel = (process.env.VITE_CATALOG_API_URL || '').replace(/\/$/, '')
  if (!clave || !panel) return json({ error: 'Canal sin configurar' }, 503)

  // Solo desde la propia tienda.
  const origen = req.headers.get('origin')
  if (!origen || URL.parse(origen)?.host !== new URL(req.url).host) return json({ error: 'Origen no permitido' }, 403)

  const crudo = await req.text()
  if (crudo.length > 50_000) return json({ error: 'Pedido demasiado grande' }, 413)
  let b
  try { b = JSON.parse(crudo) } catch { return json({ error: 'Pedido inválido' }, 400) }
  if (!b || !Array.isArray(b.items) || b.items.length > 200) return json({ error: 'Pedido inválido' }, 400)

  const { items, notas, base } = armarPedido(b)
  if (!base.referencia || !base.cliente.nombre) return json({ error: 'Faltan datos' }, 400)
  const nombres = new Map(b.items.map((i) => [texto(i?.sku, 100), texto(i?.nombre, 90)]))
  const quitados = []

  // Si un producto ya no existe en el panel, el resto del pedido entra igual.
  while (items.size > 0) {
    let r
    try {
      r = await fetch(`${panel}/api/pedidos`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${clave}` },
        body: JSON.stringify({ ...base, notas: notas(quitados), items: [...items].map(([sku, cantidad]) => ({ sku, cantidad })) }),
        signal: AbortSignal.timeout(8000),
      })
    } catch {
      return json({ error: 'El panel no responde' }, 502)
    }
    const d = await r.json().catch(() => ({}))
    if (r.ok) return json({ numero: d.numero, pendientes: quitados.length }, r.status)
    const falta = r.status === 400 && /^SKU inexistente: (.+)$/.exec(d.error ?? '')?.[1]
    if (falta && items.has(falta) && quitados.length < 10) {
      quitados.push(`${items.get(falta)} x ${nombres.get(falta) || falta} (ya no está en el panel)`)
      items.delete(falta)
      continue
    }
    console.error('panel', r.status, d.error)
    return json({ error: 'El panel rechazó el pedido' }, 502)
  }
  return json({ error: 'Sin productos del catálogo' }, 422)
}
