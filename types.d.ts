// Next generates `next-env.d.ts` with these references, but it is gitignored and the
// type check runs before it exists on a clean clone. Declaring them here keeps a fresh
// checkout type-checking without a build having run first.
/// <reference types="next" />
/// <reference types="next/image-types/global" />

declare module "*.css";
