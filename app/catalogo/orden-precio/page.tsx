import { CatalogPage, metadata as catalogMetadata } from "@/components/catalog-page"

export const metadata = catalogMetadata
export const revalidate = 300

export default function DescendingCatalogPage() {
  return <CatalogPage sortParam="price_desc" />
}
