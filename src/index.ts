import cors from "cors";
import express from "express";

import { env } from "./config/env.js";
import { connectMongo } from "./db/connect.js";
import { jsonBodyErrors } from "./middleware/jsonErrors.js";
import { sessionRevocation } from "./middleware/sessionRevocation.js";
import authRouter from "./routes/auth.js";
import commentsRouter from "./routes/comments.js";
import emailVerificationRouter from "./routes/emailVerification.js";
import friendsRouter from "./routes/friends.js";
import gamesRouter from "./routes/games.js";
import passwordResetRouter from "./routes/passwordReset.js";
import healthRouter from "./routes/health.js";
import notificationsRouter from "./routes/notifications.js";
import soundsRouter from "./routes/sounds.js";
import usersRouter from "./routes/users.js";

const app = express();

// Render terminates TLS in front of the app; trust it so req.protocol is "https" when building audio URLs.
app.set("trust proxy", 1);

app.use(
  cors({
    origin: env.corsOrigins,
    credentials: true
  })
);
app.use(express.json());

app.use(sessionRevocation);

app.use("/auth", authRouter);
app.use("/auth", passwordResetRouter);
app.use("/auth", emailVerificationRouter);
app.use("/friends", friendsRouter);
app.use("/games", gamesRouter);
app.use("/health", healthRouter);
app.use("/notifications", notificationsRouter);
app.use("/sounds", soundsRouter);
app.use("/sounds", commentsRouter);
app.use("/users", usersRouter);

app.use(jsonBodyErrors);

app.listen(env.port, () => {
  console.log(`Toones API listening on port ${env.port}.`);
});

void connectMongo(env.mongodbUri);
