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
    title: "App AI Review Copilot | AI 评论洞察与产品规划平台",
    description:
      "将 App Store 用户评论转化为问题发现、产品需求、版本规划和测试用例。",
    icons: {
      icon: "/favicon.svg",
      shortcut: "/favicon.svg",
    },
    openGraph: {
      title: "App AI Review Copilot｜AI 评论洞察与产品规划平台",
      description: "App Store 评论分析、产品需求规划与测试设计平台。",
      type: "website",
      images: [
        {
          url: image,
          width: 1664,
          height: 948,
          alt: "App AI Review Copilot AI 评论洞察与产品规划平台",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "App AI Review Copilot｜AI 评论洞察与产品规划平台",
      description: "App Store 评论分析、产品需求规划与测试设计平台。",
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
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
        {children}
      </body>
    </html>
  );
}
