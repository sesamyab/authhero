#!/usr/bin/env node

/**
 * Helper script to seed the Cloudflare D1 database, or, with the action "sync",
 * to add new Management API scopes to a database that is already seeded.
 * This script starts the seed worker, makes a request to it, and then stops it
 *
 * node seed-helper.js [username] [password] [local|remote] [seed|sync]
 */

import { spawn } from "child_process";
import { setTimeout } from "timers/promises";

const adminUsername = process.argv[2] || process.env.ADMIN_USERNAME || "admin";
const adminPassword = process.argv[3] || process.env.ADMIN_PASSWORD || "admin";
const mode = process.argv[4] || "local";
const action = process.argv[5] || "seed";

console.log(`Starting seed worker in ${mode} mode...`);

const wranglerArgs = ["dev", "src/seed.ts"];
if (mode === "remote") {
  // wrangler.local.toml holds the real database id.
  wranglerArgs.push("--remote", "--config", "wrangler.local.toml");
}

const worker = spawn("wrangler", wranglerArgs, {
  stdio: ["inherit", "pipe", "inherit"],
});

// Set once wrangler reports where the worker listens. Other URLs in its output
// (docs, the local explorer) are not the worker. Don't request "/" to see if it
// is up: that path runs the seed, with the default credentials.
let workerUrl;
let output = "";

worker.stdout?.on("data", (data) => {
  process.stdout.write(data);
  output += data.toString();
  workerUrl ??= output.match(
    /Ready on (https?:\/\/[^\s/\x1b]+)(?=[\s/\x1b])/,
  )?.[1];
});

async function waitForWorker(maxAttempts = 60, delayMs = 1000) {
  for (let i = 0; i < maxAttempts && worker.exitCode === null; i++) {
    if (workerUrl) return true;
    await setTimeout(delayMs);
    if (i > 0 && i % 5 === 0) {
      console.log(
        `Still waiting for worker... (attempt ${i + 1}/${maxAttempts})`,
      );
    }
  }
  return false;
}

console.log("Waiting for seed worker to start...");
const isReady = await waitForWorker();

if (!isReady) {
  console.error("\n❌ Seed worker failed to start");
  worker.kill();
  process.exit(1);
}

console.log(`\nMaking ${action} request to ${workerUrl}...`);

try {
  const url =
    action === "sync"
      ? `${workerUrl}/sync`
      : `${workerUrl}/?username=${encodeURIComponent(adminUsername)}&password=${encodeURIComponent(adminPassword)}`;

  const response = await fetch(url);
  const result = await response.json();

  if (response.ok) {
    console.log(
      `\n✅ ${action === "sync" ? "Sync" : "Seed"} completed successfully!`,
    );
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.error(`\n❌ ${action === "sync" ? "Sync" : "Seed"} failed:`);
    console.error(JSON.stringify(result, null, 2));
    process.exitCode = 1;
  }
} catch (error) {
  console.error("\n❌ Failed to connect to seed worker:");
  console.error(error);
  process.exitCode = 1;
} finally {
  // Stop the worker
  console.log("\nStopping seed worker...");
  worker.kill();
}
