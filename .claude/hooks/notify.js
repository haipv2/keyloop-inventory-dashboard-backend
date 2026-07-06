#!/usr/bin/env node
// Cross-platform notification hook: plays a sound and (optionally) shows a
// desktop notification. Works on Linux, macOS, and Windows; silently does
// nothing if no suitable player/notifier is installed — a hook must never
// break the session.
//
// Usage: node .claude/hooks/notify.js <sound-file> [notification message]
"use strict";

const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const soundArg = process.argv[2];
const message = process.argv[3] || "";

const soundFile = soundArg
  ? path.resolve(process.cwd(), soundArg)
  : null;

function has(cmd) {
  const probe = process.platform === "win32" ? "where" : "which";
  return spawnSync(probe, [cmd], { stdio: "ignore" }).status === 0;
}

function run(cmd, args) {
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    // ignore — best effort only
  }
}

// --- Sound ---
if (soundFile && fs.existsSync(soundFile)) {
  if (process.platform === "darwin") {
    run("afplay", [soundFile]);
  } else if (process.platform === "win32") {
    run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-Command",
      `Add-Type -AssemblyName PresentationCore; $p = New-Object System.Windows.Media.MediaPlayer; ` +
        `$p.Open([System.Uri]::new('${soundFile.replace(/'/g, "''")}')); Start-Sleep 1; $p.Play(); ` +
        `Start-Sleep 4; $p.Stop(); $p.Close()`,
    ]);
  } else {
    // Linux: try common players that handle mp3, first one found wins
    const players = [
      ["mpg123", ["-q", soundFile]],
      ["ffplay", ["-nodisp", "-autoexit", "-loglevel", "quiet", soundFile]],
      ["paplay", [soundFile]],
      ["cvlc", ["--play-and-exit", "--intf", "dummy", soundFile]],
      ["aplay", ["-q", soundFile]],
    ];
    for (const [cmd, args] of players) {
      if (has(cmd)) {
        run(cmd, args);
        break;
      }
    }
  }
}

// --- Desktop notification ---
if (message) {
  if (process.platform === "darwin") {
    run("osascript", [
      "-e",
      `display notification "${message.replace(/"/g, '\\"')}" with title "Claude Code"`,
    ]);
  } else if (process.platform === "win32") {
    const esc = message.replace(/'/g, "''");
    run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-Command",
      `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null; ` +
        `$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText01); ` +
        `$t.GetElementsByTagName('text').Item(0).AppendChild($t.CreateTextNode('${esc}')) | Out-Null; ` +
        `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Claude Code').Show([Windows.UI.Notifications.ToastNotification]::new($t))`,
    ]);
  } else if (has("notify-send")) {
    run("notify-send", ["Claude Code", message]);
  }
}
