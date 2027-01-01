// ------------------------------------------------------------
// Catálogo desde el Panel de Administración
// (https://github.com/sdv12/catalogo-limpieza · /api/publico/*)
// Convierte la respuesta de la API al shape que usa la landing.
// ------------------------------------------------------------
import { CATEGORY_ICONS } from '../data/products'

const BASE   = (import.meta.env.VITE_CATALOG_API_URL || '').replace(/\/$/, '')
const SLUG   = import.meta.env.VITE_CATALOG_SLUG || 'aromas'

/** true si la landing debe leer del panel en vez de Firestore. */
export const USING_PANEL = Boolean(BASE)

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/** Aplana producto + presentación → un "producto" de la landing. */
function toLandingProduct(prod, variante, multiPresentacion) {
  const precios = variante.precios || {}
  const minorista =
    num(precios.minorista?.precio) ||
    num(Object.values(precios)[0]?.precio)
  const mayorista = num(precios.mayorista?.precio) || minorista
  // precio de una lista por su nombre en el panel (o su código): 0 si no está cargado
  const lista = (nombre, code) =>
    num(Object.values(precios).find((x) => x?.nombre?.trim().toLowerCase() === nombre)?.precio) ||
    num(precios[code]?.precio)

  const attrs = prod.atributos || {}
  const tamano = variante.tamano
    ? `${variante.tamano}${variante.unidad ? ` ${variante.unidad}` : ''}`
    : null

  return {
    id: variante.sku || `${prod.sku_base}-${variante.nombre}`,
    productId: prod.id,
    sku: variante.sku,
    barcode: variante.codigo_barras || null,
    name: multiPresentacion
      ? `${prod.nombre} — ${variante.nombre}`
      : prod.nombre,
    brand: prod.marca || 'Aromas Córdoba',
    category: prod.categoria_slug || 'sin-categoria',
    categoryLabel: prod.categoria || null,
    // todas las categorías del producto (principal, adicionales y sus padres)
    categories: Array.isArray(prod.categorias) && prod.categorias.length
      ? prod.categorias
      : [prod.categoria_slug || 'sin-categoria'],
    description: prod.descripcion || '',
    size: tamano,
    price: minorista,
    wholesalePrice: mayorista,
    // precios por cantidad tal cual están en el panel (0 = no cargado, no se muestra)
    tierPrices: {
      min3: lista('mayorista 1', 'mayorista'),
      min48: lista('mayorista 2', 'distribuidor'),
      min120: lista('mayorista 3', 'mayorista_3'),
    },
    prices: Object.fromEntries(
      Object.entries(precios).map(([code, v]) => [code, num(v?.precio)]),
    ),
    stock: num(variante.stock),
    // foto propia de la fragancia (si tiene) primero; si no, las del producto
    image: variante.imagen || prod.imagenes?.[0] || '',
    images: variante.imagen
      ? [variante.imagen, ...(prod.imagenes || []).filter((i) => i !== variante.imagen)]
      : prod.imagenes || [],
    tags: Array.isArray(attrs.tags) ? attrs.tags : [],
    rating: num(attrs.rating) || 4.6,
    reviews: num(attrs.reviews) || 0,
    isOffer: Boolean(attrs.oferta),
    offerPercent: num(attrs.oferta_pct),
    isFeatured: Boolean(attrs.destacado),
    attributes: attrs,
    updatedAt: prod.actualizado || null,
  }
}

const POR_PAGINA = 200 // máximo que entrega el panel por pedido

/** Trae todos los productos, de a páginas. */
async function fetchProductos(signal) {
  const todos = new Map()
  for (let offset = 0; offset < 10000; offset += POR_PAGINA) {
    const r = await fetch(`${BASE}/api/publico/${SLUG}/productos?limit=${POR_PAGINA}&offset=${offset}`, { signal })
    if (!r.ok) throw new Error(`Catálogo: HTTP ${r.status}`)
    const { productos = [] } = await r.json()
    for (const p of productos) todos.set(p.id, p)
    if (productos.length < POR_PAGINA) break
  }
  return [...todos.values()]
}

// ------------------------------------------------------------
// Carga incremental con respaldo en el navegador
// 1. Se muestra al instante la copia guardada (si hay).
// 2. Se consulta el índice del panel: versión + huella de cada producto.
//    Si la versión es la misma, no se baja nada más.
// 3. Si cambió, se piden SOLO los productos con huella distinta y se sacan
//    los que ya no están. Si algo falla, carga completa como siempre.
// ------------------------------------------------------------
const CLAVE_RESPALDO = `aromas:catalogo:${SLUG}:v1`
const POR_LOTE = 50 // ids por pedido (la URL no puede ser enorme)

function leerRespaldoCrudo() {
  try {
    const r = JSON.parse(localStorage.getItem(CLAVE_RESPALDO))
    if (r && r.v === 1 && typeof r.version === 'string' && Array.isArray(r.productos)) return r
  } catch { /* respaldo dañado o sin acceso */ }
  return null
}

function guardarRespaldo(respaldo) {
  try {
    localStorage.setItem(CLAVE_RESPALDO, JSON.stringify(respaldo))
  } catch {
    // sin espacio: mejor no guardar nada que guardar algo a medias
    try { localStorage.removeItem(CLAVE_RESPALDO) } catch { /* nada */ }
  }
}

async function fetchIndice(signal) {
  const r = await fetch(`${BASE}/api/publico/${SLUG}/indice`, { signal })
  if (!r.ok) throw new Error(`Índice: HTTP ${r.status}`)
  const indice = await r.json()
  if (typeof indice?.version !== 'string' || !Array.isArray(indice.productos)) throw new Error('Índice inválido')
  return indice
}

async function fetchPorIds(ids, signal) {
  const lotes = []
  for (let i = 0; i < ids.length; i += POR_LOTE) lotes.push(ids.slice(i, i + POR_LOTE))
  const out = []
  // de a 4 pedidos a la vez para no saturar
  for (let i = 0; i < lotes.length; i += 4) {
    const res = await Promise.all(lotes.slice(i, i + 4).map(async (lote) => {
      const r = await fetch(`${BASE}/api/publico/${SLUG}/productos?ids=${lote.join(',')}`, { signal })
      if (!r.ok) throw new Error(`Catálogo: HTTP ${r.status}`)
      return (await r.json()).productos || []
    }))
    for (const ps of res) out.push(...ps)
  }
  return out
}

/** Productos crudos del panel, bajando solo lo que cambió desde la última visita. */
async function fetchProductosIncremental(signal) {
  const indice = await fetchIndice(signal)
  const previo = leerRespaldoCrudo()
  if (previo && previo.version === indice.version) return { productos: previo.productos, version: indice.version }

  const guardados = new Map((previo?.productos || []).map((p) => [p.id, p]))
  const faltan = indice.productos.filter(([id, h]) => guardados.get(id)?._h !== h).map(([id]) => id)
  const nuevos = new Map((faltan.length ? await fetchPorIds(faltan, signal) : []).map((p) => [p.id, p]))
  const productos = []
  for (const [id, h] of indice.productos) {
    const p = nuevos.has(id) ? { ...nuevos.get(id), _h: h } : guardados.get(id)
    if (p) productos.push(p)
  }
  return { productos, version: indice.version }
}

/** Convierte productos crudos del panel + meta al shape de la landing. */
function armarCatalogo(productos, meta) {
  const products = []
  for (const prod of productos) {
    const presentaciones = prod.presentaciones?.length
      ? prod.presentaciones
      : [{ sku: prod.sku_base, nombre: 'Único', precios: {}, stock: 0 }]
    const multi = presentaciones.length > 1
    for (const v of presentaciones) {
      products.push(toLandingProduct(prod, v, multi))
    }
  }

  const categories = (meta?.categorias || [])
    .filter((c) => !c.padre) // solo raíz en el filtro principal
    .map((c) => ({
      id: c.slug,
      label: c.nombre,
      icon: CATEGORY_ICONS[c.slug] || CATEGORY_ICONS._default,
      count: c.productos,
    }))

  const brands = [...new Set(products.map((p) => p.brand).filter(Boolean))].sort()

  return { products, categories, brands, meta }
}

/** Catálogo guardado de la visita anterior (para mostrar al instante) o null. */
export function leerRespaldo() {
  if (!BASE) return null
  const r = leerRespaldoCrudo()
  return r ? armarCatalogo(r.productos, r.meta) : null
}

/** Descarga productos + metadatos del catálogo del panel (incremental). */
export async function fetchCatalog(signal) {
  if (!BASE) throw new Error('VITE_CATALOG_API_URL no configurada')

  const metaP = fetch(`${BASE}/api/publico/${SLUG}/meta`, { signal })
    .then((r) => (r.ok ? r.json() : null))
    .catch((e) => { if (e.name === 'AbortError') throw e; return null })

  let productos
  let version = null
  try {
    ({ productos, version } = await fetchProductosIncremental(signal))
  } catch (e) {
    if (e.name === 'AbortError') throw e
    // eslint-disable-next-line no-console
    console.warn('[catálogo] carga incremental no disponible, cargo todo:', e)
    productos = await fetchProductos(signal)
  }
  const meta = (await metaP) ?? leerRespaldoCrudo()?.meta ?? null
  if (version) guardarRespaldo({ v: 1, version, productos, meta, guardado: Date.now() })

  return armarCatalogo(productos, meta)
}

/**
 * "Avisame cuando haya stock": anota al cliente en el panel. El mail le
 * llega cuando vuelve el stock. Devuelve "anotado" | "ya_anotado" | "hay_stock".
 */
export async function avisarCuandoHaya({ sku, email, nombre }) {
  if (!BASE) throw new Error('VITE_CATALOG_API_URL no configurada')
  const r = await fetch(`${BASE}/api/publico/${SLUG}/avisame`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sku, email, nombre }),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.error || 'No se pudo anotar el aviso')
  return data.estado
}
