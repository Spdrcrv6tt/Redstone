"use client";

import { Providers } from "@/components/Providers";
import { ChatApp } from "@/components/ChatApp";

export default function Home() {
  return (
    <Providers>
      <ChatApp />
    </Providers>
  );
}
