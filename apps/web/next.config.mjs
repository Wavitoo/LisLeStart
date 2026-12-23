/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  // Les serveurs des tests e2e ont leur propre dossier : sinon ils écrasent les chunks du `next dev` de :3000
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  transpilePackages: ["@lislestart/shared"],
  // Pastille « N » de Next en dev : elle masquait la carte profil de la barre latérale
  devIndicators: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
