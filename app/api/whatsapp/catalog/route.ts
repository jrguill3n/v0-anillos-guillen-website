import { createHmac, randomUUID, timingSafeEqual } from "node:crypto"
import { revalidatePath, revalidateTag } from "next/cache"
import { createClient } from "@/lib/supabase/server"

export const runtime = "nodejs"

type Client = Awaited<ReturnType<typeof createClient>>
type Field = "price" | "photo" | "gold" | "diamond"
type Ring = { id: string; code: string; price: number | null; image_url: string | null; metal_color: string | null; main_diamond_points: number; is_active: boolean }
const ringColumns = "id, code, price, image_url, metal_color, main_diamond_points, is_active"
const goldColors = ["amarillo", "blanco", "rosa"]
type AddProgress =
  | { stage: "code" }
  | { stage: "gold"; code: string }
  | { stage: "diamond"; code: string; gold: string }
  | { stage: "price"; code: string; gold: string; points: number }
  | { stage: "photo"; code: string; gold: string; points: number; price: number }
type Draft =
  | { step: "code"; field?: Field; hide?: boolean }
  | { step: "field"; ring: Ring }
  | { step: "value"; field: Field; ring: Ring }
  | { step: "confirm"; field: Field; ringId: string; code: string; previous: string | null; price?: number; mediaId?: string; value?: string }
  | ({ step: "add" } & AddProgress)
  | { step: "confirm"; field: "add"; code: string; gold: string; points: number; price: number; mediaId: string }
  | { step: "confirm"; field: "hide"; ringId: string; code: string; imageUrl: string | null }
type Message = {
  id: string
  from?: string
  from_user_id?: string
  text?: { body: string }
  image?: { id: string }
  interactive?: { button_reply?: { id: string }; list_reply?: { id: string } }
}
type Webhook = {
  entry?: { changes?: { value?: { metadata?: { phone_number_id?: string }; messages?: Message[] } }[] }[]
}

const money = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" })
const maxBytes = 5 * 1024 * 1024
const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png" }

function textEqual(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function GET(request: Request) {
  const params = new URL(request.url).searchParams
  const token = process.env.WHATSAPP_VERIFY_TOKEN
  const challenge = params.get("hub.challenge")
  if (token && challenge && params.get("hub.mode") === "subscribe" &&
      textEqual(params.get("hub.verify_token") ?? "", token)) {
    return new Response(challenge)
  }
  return new Response(null, { status: 403 })
}

class GraphRequestError extends Error {
  constructor(readonly status: number, readonly code?: number) {
    super(`WhatsApp API status ${status}`)
  }
}

async function graph(path: string, body?: object) {
  const version = process.env.WHATSAPP_GRAPH_VERSION
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN
  if (!accessToken || !version || !/^v\d+\.\d+$/.test(version)) throw new Error("WhatsApp configuration missing")
  const response = await fetch(`https://graph.facebook.com/${version}/${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    const error = payload?.error
    console.error("WhatsApp Graph request rejected", {
      operation: body ? "send_message" : "get_media",
      status: response.status,
      code: typeof error?.code === "number" ? error.code : undefined,
      subcode: typeof error?.error_subcode === "number" ? error.error_subcode : undefined,
    })
    throw new GraphRequestError(response.status, typeof error?.code === "number" ? error.code : undefined)
  }
  return response.json()
}

async function send(to: string, body: string, buttons?: [string, string][], replyTo?: string, imageUrl?: string) {
  const path = `${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`
  const payload = {
    messaging_product: "whatsapp",
    to,
    ...(replyTo && { context: { message_id: replyTo } }),
    ...(buttons ? {
      type: "interactive",
      interactive: {
        type: buttons.length > 3 ? "list" : "button",
        ...(imageUrl && buttons.length <= 3 ? { header: { type: "image", image: { link: imageUrl } } } : {}),
        body: { text: body },
        action: buttons.length > 3
          ? { button: "Elegir dato", sections: [{ rows: buttons.map(([id, title]) => ({ id, title })) }] }
          : { buttons: buttons.map(([id, title]) => ({ type: "reply", reply: { id, title } })) },
      },
    } : { type: "text", text: { body } }),
  }

  try {
    return await graph(path, payload)
  } catch (error) {
    // Meta's test recipient list can store Mexican numbers with or without the legacy mobile prefix.
    // Retry only after an explicit recipient rejection. Keep the inbound sender identity for authorization and drafts.
    if (!(error instanceof GraphRequestError) || error.status !== 400 || error.code !== 131030) throw error
    const alternate = /^521\d{10}$/.test(to) ? `52${to.slice(3)}`
      : /^52\d{10}$/.test(to) ? `521${to.slice(2)}`
      : null
    if (!alternate) throw error
    return graph(path, { ...payload, to: alternate })
  }
}

function parsePrice(input: string) {
  const value = input.trim().replace(/^\$\s*/, "").replace(/\s*(?:mxn|pesos)$/i, "")
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value)) return null
  const price = Number(value.replaceAll(",", ""))
  return price > 0 && price <= 99_999_999.99 ? price : null
}

function parsePoints(input: string) {
  return /^\d{1,2}(?:\.\d{1,2})?$/.test(input) ? Number(input) : null
}

function normalizeLabel(input: string) {
  const label = input.trim().replace(/\s+/g, " ")
  return /^[\p{L}\p{N}_ -]{1,50}$/u.test(label) ? label : null
}

async function uploadPhoto(db: Client, token: string, mediaId: string) {
  if (!/^\d+$/.test(mediaId)) throw new Error("Invalid media ID")
  const media = await graph(`${mediaId}?phone_number_id=${process.env.WHATSAPP_PHONE_NUMBER_ID}`)
  const extension = extensions[media.mime_type]
  if (!extension || !(media.file_size > 0 && media.file_size <= maxBytes)) return null
  const url = new URL(media.url)
  if (url.protocol !== "https:" || url.hostname !== "lookaside.fbsbx.com") throw new Error("Unexpected media host")
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error("WhatsApp photo download failed")
  const bytes = await response.arrayBuffer()
  if (!bytes.byteLength || bytes.byteLength > maxBytes) return null
  const path = `rings/whatsapp-${token}.${extension}`
  const bucket = db.storage.from("ring-images")
  const { error } = await bucket.upload(path, bytes, { contentType: media.mime_type, upsert: true })
  if (error) throw error
  return { path, url: bucket.getPublicUrl(path).data.publicUrl }
}

async function handle(sender: string, message: Message) {
  const db = await createClient()
  const { data: current, error } = await db.from("whatsapp_catalog_drafts")
    .select("token, state, expires_at").eq("sender", sender).maybeSingle()
  if (error) throw error
  const active = current && Date.parse(current.expires_at) > Date.now() ? current : null
  const state = active?.state as Draft | undefined
  const input = message.text?.body.trim() ?? ""
  const button = message.interactive?.button_reply?.id ?? message.interactive?.list_reply?.id ?? ""

  async function save(draft: Draft) {
    const token = randomUUID()
    const values = { token, state: draft, expires_at: new Date(Date.now() + 30 * 60_000).toISOString() }
    const result = current
      ? await db.from("whatsapp_catalog_drafts").update(values).eq("sender", sender).eq("token", current.token).select("token").maybeSingle()
      : await db.from("whatsapp_catalog_drafts").insert({ sender, ...values }).select("token").single()
    if (result.error) throw result.error
    return result.data?.token as string | undefined
  }

  async function preview(draft: Extract<Draft, { step: "confirm" }>) {
    const token = await save(draft)
    if (!token) return send(sender, "La conversación cambió. Vuelve a intentar.")
    const summary = draft.field === "price"
      ? `Anillo ${draft.code}\nPrecio actual: ${draft.previous === null ? "sin precio" : money.format(Number(draft.previous))}\nPrecio nuevo: ${money.format(draft.price!)} MXN`
      : draft.field === "photo"
        ? `${draft.code}\n¿Usar la foto que acabas de enviar como imagen del catálogo?`
        : draft.field === "add"
          ? `¿Publicar ${draft.code}?\nOro ${draft.gold} 14K\nDiamante central: ${draft.points} puntos\nPrecio: ${money.format(draft.price)} MXN\nFoto: la que acabas de enviar.`
          : draft.field === "hide"
            ? `¿Ocultar ${draft.code} del catálogo? Podrás volver a mostrarlo desde el admin.`
            : `${draft.code}\n${draft.field === "gold" ? "Color de oro 14K" : "Diamante central (puntos)"}: ${draft.previous ?? "sin dato"} → ${draft.value}`
    const confirmLabel = draft.field === "add" ? "Publicar" : draft.field === "hide" ? "Ocultar" : "Confirmar"
    const buttons: [string, string][] = [[`confirm:${token}`, confirmLabel], [`cancel:${token}`, "Cancelar"]]
    const quotedPhoto = draft.field === "photo" || draft.field === "add" ? message.id : undefined
    const catalogPhoto = draft.field === "hide" && draft.imageUrl?.startsWith("https://") ? draft.imageUrl : undefined
    return send(sender, summary, buttons, quotedPhoto, catalogPhoto)
  }

  async function chooseField(ring: Ring) {
    const token = await save({ step: "field", ring })
    if (!token) return
    return send(sender, `${ring.code}\nPrecio: ${ring.price === null ? "sin precio" : money.format(ring.price)} MXN\nOro: ${ring.metal_color ?? "sin dato"} 14K\nDiamante central: ${ring.main_diamond_points} puntos\n\n¿Qué quieres cambiar?`, [
      [`field:${token}:price`, "Precio"],
      [`field:${token}:photo`, "Foto"],
      [`field:${token}:gold`, "Oro"],
      [`field:${token}:diamond`, "Diamante"],
    ])
  }

  async function askValue(field: Field, ring: Ring) {
    const token = await save({ step: "value", field, ring })
    if (!token) return
    const prompts = {
      price: "¿Cuál es el nuevo precio en pesos?",
      photo: "Envía la nueva foto (JPEG o PNG, hasta 5 MB).",
      gold: "¿Qué color de oro de 14K quieres?",
      diamond: "¿Cuántos puntos tiene el nuevo diamante central?",
    }
    return send(sender, `${ring.code}\n${prompts[field]}`, field === "gold"
      ? goldColors.map((color) => [`gold:${token}:${color}`, color])
      : undefined)
  }

  if (button === "update-ring") {
    if (await save({ step: "code" })) return send(sender, "¿Qué anillo quieres actualizar? Escribe Anillo 2822 o 2822, por ejemplo.")
    return
  }

  if (button === "add-ring") {
    if (await save({ step: "add", stage: "code" })) return send(sender, "¿Cómo quieres que aparezca el anillo en el catálogo? Ejemplo: Anillo 2822.")
    return
  }

  if (button === "hide-ring") {
    if (await save({ step: "code", hide: true })) return send(sender, "¿Qué anillo quieres quitar del catálogo? Escribe el nombre o código.")
    return
  }

  if (button.startsWith("field:")) {
    const [, token, field] = button.split(":")
    if (state?.step === "field" && active?.token === token && (field === "price" || field === "photo" || field === "gold" || field === "diamond")) {
      return askValue(field, state.ring)
    }
    return send(sender, "Esa selección venció. Escribe «menú» para empezar de nuevo.")
  }

  if (button.startsWith("again:")) {
    const token = button.slice(6)
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(token)) return
    const { data: change, error: auditError } = await db.from("whatsapp_catalog_changes")
      .select("ring_id").eq("sender", sender).eq("token", token).maybeSingle()
    if (auditError) throw auditError
    if (!change) return send(sender, "Escribe «menú» para elegir un anillo.")
    const { data: ring, error: ringError } = await db.from("rings").select(ringColumns).eq("id", change.ring_id).maybeSingle()
    if (ringError) throw ringError
    if (!ring) return send(sender, "El anillo ya no está disponible.")
    return chooseField(ring)
  }

  if (button.startsWith("confirm:")) {
    const token = button.slice(8)
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(token)) return
    let photo: Awaited<ReturnType<typeof uploadPhoto>> = null
    if (active?.token === token && state?.step === "confirm" && "mediaId" in state && state.mediaId) {
      photo = await uploadPhoto(db, token, state.mediaId)
      if (!photo) {
        if (state.field === "add") {
          const { code, gold, points, price } = state
          await save({ step: "add", stage: "photo", code, gold, points, price })
          return send(sender, "La imagen no es compatible. Envía otra foto JPEG o PNG de hasta 5 MB.")
        }
        return send(sender, "Usa una foto JPEG o PNG de hasta 5 MB. Escribe «cambiar foto» para volver a intentarlo.")
      }
    }
    const { data: outcome, error: confirmError } = await db.rpc("confirm_whatsapp_catalog_change", {
      p_sender: sender, p_token: token, p_photo_url: photo?.url ?? null,
    })
    if (confirmError) throw confirmError
    if (outcome === "saved") {
      revalidateTag("rings", { expire: 0 })
      revalidatePath("/catalogo")
      revalidatePath("/catalogo/[slug]", "page")
      revalidatePath("/admin/dashboard")
      const change = state?.step === "confirm" && active?.token === token ? state.field : null
      if (change === "add") return send(sender, "Anillo publicado en el catálogo.")
      if (change === "hide") return send(sender, "Anillo oculto. Puedes volver a mostrarlo desde el admin.")
      return send(sender, "Cambio guardado en el catálogo.", [[`again:${token}`, "Cambiar otro dato"], ["update-ring", "Otro anillo"]])
    }
    if (photo) await db.storage.from("ring-images").remove([photo.path])
    if (outcome === "duplicate") return send(sender, "Ya existe un anillo con ese nombre o código. Escribe «menú» para intentarlo con otro.")
    return send(sender, outcome === "conflict"
      ? "El anillo cambió mientras revisabas. Empieza de nuevo para ver los datos actuales."
      : "Esta confirmación venció o fue sustituida. Empieza de nuevo.")
  }

  if (button.startsWith("cancel:") || /^cancelar$/i.test(input)) {
    if (!active || (button && button !== `cancel:${active.token}`)) return send(sender, "Ese borrador ya no está activo.")
    const { error: cancelError } = await db.from("whatsapp_catalog_drafts").delete().eq("sender", sender).eq("token", active.token)
    if (cancelError) throw cancelError
    return send(sender, "Cambio cancelado.")
  }

  const directPrice = input.match(/^(?:actualiza\w*|cambia\w*)\s+(?:el\s+)?precio\s+(?:del\s+)?(.+?)\s+a\s+(.+)$/i)
  const directPhoto = input.match(/^(?:actualiza\w*|cambia\w*)\s+(?:la\s+)?foto(?:\s+del\s+(.+))?$/i)
  const isPriceMenu = button === "choose-price" || /^(?:cambiar\s+)?precio$/i.test(input)
  const field = directPrice || isPriceMenu ? "price" : directPhoto || button === "choose-photo" ? "photo" : undefined

  const wantsMenu = /^(?:hola|men[uú])$/i.test(input)
  if (state?.step === "add" && !wantsMenu && !field) {
    switch (state.stage) {
      case "code": {
        const code = normalizeLabel(input)
        if (!code) return send(sender, "Escribe un nombre de hasta 50 caracteres, por ejemplo Anillo 2822.")
        const token = await save({ step: "add", stage: "gold", code })
        if (token) return send(sender, "¿De qué color es el oro de 14K?", goldColors.map((color) => [`gold:${token}:${color}`, color]))
        return
      }
      case "gold": {
        const prefix = `gold:${active?.token}:`
        const gold = button.startsWith(prefix) ? button.slice(prefix.length) : input.toLowerCase()
        if (!goldColors.includes(gold)) return send(sender, "Elige amarillo, blanco o rosa.")
        if (await save({ ...state, stage: "diamond", gold })) return send(sender, "¿Cuántos puntos tiene el diamante central?")
        return
      }
      case "diamond": {
        const points = parsePoints(input)
        if (points === null) return send(sender, "Escribe un número entre 0 y 99.99, por ejemplo 15.")
        if (await save({ ...state, stage: "price", points })) return send(sender, "¿Cuál es el precio en pesos?")
        return
      }
      case "price": {
        const price = parsePrice(input)
        if (price === null) return send(sender, "Escribe un precio válido en pesos, por ejemplo 20000.")
        if (await save({ ...state, stage: "photo", price })) return send(sender, "Envía una foto JPEG o PNG de hasta 5 MB.")
        return
      }
      case "photo":
        if (!message.image?.id) return send(sender, "Adjunta la foto como imagen o escribe «cancelar».")
        return preview({ ...state, step: "confirm", field: "add", mediaId: message.image.id })
    }
  }
  if (field || (state?.step === "code" && !wantsMenu)) {
    const selected = field ?? (state?.step === "code" ? state.field : undefined)
    const code = directPrice?.[1] ?? directPhoto?.[1] ?? (field ? "" : input)
    if (!code) {
      if (await save({ step: "code", field: selected })) return send(sender, "¿Qué anillo quieres cambiar? Escribe el nombre que ves en el catálogo, por ejemplo Anillo 2822 o 2822.")
      return
    }
    const label = normalizeLabel(code)
    if (!label) return send(sender, "Escribe el nombre tal como aparece en el catálogo, por ejemplo Anillo 2822.")
    const number = label.match(/^(?:anillo\s+)?(\d[\w-]*)$/i)?.[1]
    const labels = number ? [number, `Anillo ${number}`] : [label]
    const matches = await Promise.all(labels.flatMap((candidate) =>
      (["code", "name"] as const).map((column) =>
        db.from("rings").select(ringColumns)
          .ilike(column, candidate.replaceAll("_", "\\_")).limit(2),
      ),
    ))
    const unique = new Map<string, Ring>()
    for (const match of matches) {
      if (match.error) throw match.error
      for (const ring of match.data) unique.set(ring.id, ring)
    }
    const rings = [...unique.values()]
    if (rings.length !== 1) return send(sender, rings.length ? "Hay más de un anillo con ese código. Usa el panel admin para elegir la ficha." : "No encontré un anillo con ese código.")
    const ring: Ring = rings[0]
    if (!field && state?.step === "code" && state.hide) {
      if (!ring.is_active) return send(sender, `${ring.code} ya está oculto.`)
      return preview({ step: "confirm", field: "hide", ringId: ring.id, code: ring.code, imageUrl: ring.image_url })
    }
    const price = directPrice ? parsePrice(directPrice[2]) : null
    if (price !== null) return preview({ step: "confirm", field: "price", ringId: ring.id, code: ring.code, previous: ring.price?.toString() ?? null, price })
    return selected ? askValue(selected, ring) : chooseField(ring)
  }

  if (state?.step === "value" && !wantsMenu) {
    const ring = state.ring
    if (state.field === "price") {
      const price = parsePrice(input)
      if (price === null) return send(sender, "Escribe un precio válido en pesos, por ejemplo 10000 o 10,000.50.")
      return preview({ step: "confirm", field: "price", ringId: ring.id, code: ring.code, previous: ring.price?.toString() ?? null, price })
    }
    if (state.field === "gold") {
      const prefix = `gold:${active?.token}:`
      const value = button.startsWith(prefix) ? button.slice(prefix.length) : input.toLowerCase()
      if (!goldColors.includes(value)) return send(sender, "Elige amarillo, blanco o rosa.")
      return preview({ step: "confirm", field: "gold", ringId: ring.id, code: ring.code, previous: ring.metal_color, value })
    }
    if (state.field === "diamond") {
      const points = parsePoints(input)
      if (points === null) return send(sender, "Escribe un número entre 0 y 99.99, por ejemplo 15.")
      return preview({ step: "confirm", field: "diamond", ringId: ring.id, code: ring.code, previous: ring.main_diamond_points?.toString() ?? null, value: points.toString() })
    }
    if (!message.image?.id) return send(sender, "Adjunta la foto como imagen o escribe «cancelar».")
    return preview({ step: "confirm", field: "photo", ringId: ring.id, code: ring.code, previous: ring.image_url, mediaId: message.image.id })
  }

  return send(sender, "¿Qué quieres hacer en el catálogo?", [["update-ring", "Actualizar anillo"], ["add-ring", "Agregar anillo"], ["hide-ring", "Quitar del catálogo"]])
}

export async function POST(request: Request) {
  const secret = process.env.WHATSAPP_APP_SECRET
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID
  if (!secret || !phoneId) return new Response(null, { status: 503 })
  const body = await request.text()
  const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`
  if (!textEqual(request.headers.get("x-hub-signature-256") ?? "", signature)) return new Response(null, { status: 401 })
  const allowed = new Set((process.env.WHATSAPP_ALLOWED_SENDERS ?? "").split(",").map((id) => id.trim()).filter(Boolean))
  try {
    const webhook: Webhook = JSON.parse(body)
    for (const entry of webhook.entry ?? []) {
      for (const { value } of entry.changes ?? []) {
        if (value?.metadata?.phone_number_id !== phoneId) continue
        for (const message of value.messages ?? []) {
          const sender = [message.from_user_id, message.from].find((id): id is string => Boolean(id && allowed.has(id)))
          if (sender) await handle(sender, message)
        }
      }
    }
    return new Response(null, { status: 200 })
  } catch {
    console.error("WhatsApp catalog webhook failed")
    return new Response(null, { status: 500 })
  }
}
