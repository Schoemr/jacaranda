import { defineConfig } from "vite";

interface Req {
  url?: string;
}

export default defineConfig({
  plugins: [
    {
      // /preview is served by viewer.html, like the real server does.
      name: "pretty-urls",
      configureServer(server) {
        server.middlewares.use((req: Req, _res: unknown, next: () => void) => {
          if (req.url && /^\/preview\/?(\?.*)?$/.test(req.url)) req.url = "/viewer.html";
          next();
        });
      },
    },
  ],
  server: {
    proxy: {
      "/api": "http://127.0.0.1:3000",
    },
  },
  build: {
    rollupOptions: {
      input: { main: "index.html", viewer: "viewer.html" },
    },
  },
});
