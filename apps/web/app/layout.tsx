import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { Footer, Header, TestnetBanner } from "@/components/chrome";
import { Providers } from "@/components/providers";
import { SmoothScroll } from "@/components/smooth-scroll";
import { PageMotion } from "@/components/page-motion";
import { SiteOnly } from "@/components/site-chrome";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Cuewright — Subtitles you only pay for when they arrive", template: "%s · Cuewright" },
  description:
    "Upload a recording and set a budget. Cuewright hires transcription providers one segment at a time, pays each when its work passes, and replaces any that stall. Aevum Testnet.",
};

export const viewport: Viewport = { themeColor: "#000000" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="min-h-dvh flex flex-col">
        <noscript>
          <style>{"[data-reveal],.tl>li{opacity:1!important;transform:none!important;filter:none!important}"}</style>
        </noscript>
        <SmoothScroll />
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 btn btn-secondary z-50">
          Skip to content
        </a>
        <Providers>
          <PageMotion />
          <SiteOnly>
            <TestnetBanner />
            <Header />
          </SiteOnly>
          <main id="main" className="flex-1">
            {children}
          </main>
          <SiteOnly>
            <Footer />
          </SiteOnly>
        </Providers>
      </body>
    </html>
  );
}
