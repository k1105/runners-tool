import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Curve Type Fitter",
  description: "SVG curve and glyph path fitting interface prototype.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
