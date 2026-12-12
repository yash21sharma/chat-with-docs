import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import multer from "multer";
import { authRouter } from "./routes/auth.js";
import { documentsRouter } from "./routes/documents.js";
import { conversationsRouter } from "./routes/conversations.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  // Cheap CSRF defence on top of SameSite=Lax cookies: state-changing requests must be
  // JSON or multipart sent by our own frontend, which always sets this header.
  app.use((req, res, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && req.get("x-requested-with") !== "chatdocs") {
      res.status(403).json({ error: "Missing request header" });
      return;
    }
    next();
  });

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.use("/api/auth", authRouter);
  app.use("/api/documents", documentsRouter);
  app.use("/api/conversations", conversationsRouter);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? "File is too large" : "Upload failed";
      res.status(413).json({ error: msg });
      return;
    }
    console.error(err);
    if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
  });
  return app;
}
