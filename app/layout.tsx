import type {Metadata} from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Batch Auction — one clearing price for the whole block",
  description:
    "A uniform-price on-chain batch auction that settles in O(log n): a solver proposes the clearing tick and the contract verifies it with two Fenwick-tree prefix queries, so settlement never sorts the book.",
  openGraph: {
    title: "Batch Auction — one clearing price for the whole block",
    description:
      "Uniform-price settlement verified on-chain in O(log n), with the compiled contract executed live in the page.",
    type: "website"
  }
};

export default function RootLayout({children}: {children: React.ReactNode}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
