/** @type {import('next').NextConfig} */
const nextConfig = {
    env: {
        stackbitPreview: process.env.STACKBIT_PREVIEW
    },
    trailingSlash: true,
    reactStrictMode: true,
    experimental: {
        appDir: true, // Already enabled
    },
    // Add output configuration for static site generation
    output: 'export', // Ensures static export, compatible with Netlify
    // NOTE: Next.js headers() is ignored for static exports (see build
    // warning) - security headers live in netlify.toml instead.
};

module.exports = nextConfig;
