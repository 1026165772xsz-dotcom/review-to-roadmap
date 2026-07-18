import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export async function generateMetadata(): Promise<Metadata> {
  const incomingHeaders = await headers();
  const host = incomingHeaders.get("x-forwarded-host") ?? incomingHeaders.get("host");
  const protocol =
    incomingHeaders.get("x-forwarded-proto") ??
    (host?.startsWith("localhost") ? "http" : "https");
  const origin = host ? `${protocol}://${host}` : "http://localhost:3000";
  const image = `${origin}/og.png`;

  return {
    metadataBase: new URL(origin),
    title: "Review → Roadmap | Evidence Workbench",
    description:
      "Turn App Store reviews into evidence-grounded findings, a PRD, and traceable test cases.",
    icons: {
      icon: "/favicon.svg",
      shortcut: "/favicon.svg",
    },
    openGraph: {
      title: "Review Intelligence",
      description:
        "Evidence-driven App Store analysis from reviews to findings, requirements, and tests.",
      type: "website",
      images: [{ url: image, width: 1664, height: 948, alt: "Review Intelligence evidence-to-roadmap platform" }],
    },
    twitter: {
      card: "summary_large_image",
      title: "Review Intelligence",
      description:
        "Evidence-driven App Store analysis from reviews to findings, requirements, and tests.",
      images: [image],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
