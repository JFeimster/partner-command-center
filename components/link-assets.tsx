"use client";

import { useState } from "react";
import QRCode from "qrcode";

type SavedLink = { id: string; label: string; url: string };

export function LinkAssets({ links }: { links: SavedLink[] }) {
  const [message, setMessage] = useState("");
  const safeLinks = links.filter((link) => {
    try {
      const url = new URL(link.url);
      return url.protocol === "https:" && ["capital.distilledfunding.com", "distilled-go.vercel.app"].includes(url.hostname) && !url.username && !url.password && !url.port;
    } catch {
      return false;
    }
  });

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("Copied to clipboard.");
    } catch {
      setMessage("Copy failed. Select and copy the link instead.");
    }
  }

  async function downloadQr(link: SavedLink) {
    try {
      const data = await QRCode.toDataURL(link.url, { width: 800, margin: 2 });
      const anchor = document.createElement("a");
      anchor.href = data;
      anchor.download = "partner-link-qr.png";
      anchor.click();
      setMessage("QR code downloaded.");
    } catch {
      setMessage("Could not create the QR code.");
    }
  }

  if (!safeLinks.length) return null;
  return <section className="portal-form-section">
    <div><span className="workspace-kicker">SHARE</span><h2>Link assets</h2><p>Copy a saved link or download its QR code.</p></div>
    <div>{safeLinks.map((link) => <div key={link.id}>
      <strong>{link.label}</strong><p><a href={link.url} rel="noopener noreferrer">{link.url}</a></p>
      <button type="button" className="button" onClick={() => copy(link.url)}>Copy link</button>{" "}
      <button type="button" className="button" onClick={() => downloadQr(link)}>Download QR</button>
    </div>)}<p role="status">{message}</p></div>
  </section>;
}
