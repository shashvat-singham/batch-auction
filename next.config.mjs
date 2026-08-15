/** @type {import('next').NextConfig} */
export default {
  // The EVM packages ship ESM with their own wasm/crypto shims; letting Next bundle
  // them into the serverless function is where that goes wrong. They stay external.
  serverExternalPackages: ["@ethereumjs/evm", "@ethereumjs/util", "@ethereumjs/common", "@ethereumjs/statemanager"]
};
