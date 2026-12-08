import { createClient } from "@supabase/supabase-js"
import { unstable_cache } from "next/cache"

export const getCatalogRings = unstable_cache(
  async () => {
    const url = process.env.SUPABASE_URL
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!url || !key) throw new Error("Missing Supabase environment variables")

    // The public result is shared across visitors and independent of session cookies.
    const supabase = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data, error } = await supabase
      .from("rings")
      .select("id, slug, code, name, price, image_url, main_diamond_points, diamond_points, side_diamond_points, metal_color")
      .eq("is_active", true)
      .order("price", { ascending: true })
    if (error) throw new Error(error.message)
    return data.filter((ring) => ring.slug && ring.code && ring.image_url && ring.price != null)
  },
  ["public-ring-catalog-v1"],
  { tags: ["rings"], revalidate: 300 },
)
