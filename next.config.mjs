/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
  async redirects() {
    return [
      { source: "/catalogo.pdf", destination: "/catalogo", permanent: true },
    ]
  },
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: "/catalogo",
          has: [{ type: "query", key: "sort", value: "price_desc" }],
          destination: "/catalogo/orden-precio",
        },
      ],
      afterFiles: [],
      fallback: [],
    }
  },
}

export default nextConfig
