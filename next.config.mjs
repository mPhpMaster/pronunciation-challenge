/** @type {import('next').NextConfig} */
export default {
  output: 'export',
  images: { unoptimized: true },
  webpack: (config) => {
    // Transformers.js: browser build only
    config.resolve.alias = { ...config.resolve.alias, sharp$: false, 'onnxruntime-node$': false };
    return config;
  },
};
