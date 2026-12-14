import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "noblephox",
  description: "noblephox — projects and interactive showcases",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full">
      <body className="min-h-full antialiased">{children}</body>
    </html>
  );
}
