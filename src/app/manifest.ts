import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Chat-in-go",
    short_name: "Chat-in-go",
    description:
      "Create a business page. People join with a link or QR code and can message you right away.",
    start_url: "/inbox",
    display: "standalone",
    orientation: "portrait-primary",
    background_color: "#e9e9e9",
    theme_color: "#e9e9e9",
    icons: [
      {
        src: "/icon.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/apple-icon.png",
        sizes: "180x180",
        type: "image/png",
        purpose: "any",
      },
    ],
  };
}
