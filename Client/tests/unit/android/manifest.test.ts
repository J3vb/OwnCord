import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const MAIN = join(__dirname, "../../../src-tauri/gen/android/app/src/main");
const manifest = readFileSync(join(MAIN, "AndroidManifest.xml"), "utf8");
const gradle = readFileSync(join(MAIN, "../../build.gradle.kts"), "utf8");
const extractionRules = readFileSync(join(MAIN, "res/xml/data_extraction_rules.xml"), "utf8");
const filePaths = readFileSync(join(MAIN, "res/xml/file_paths.xml"), "utf8");
const networkConfig = readFileSync(join(MAIN, "res/xml/network_security_config.xml"), "utf8");
const shareIn = readFileSync(join(MAIN, "java/com/owncord/client/ShareInPlugin.kt"), "utf8");
const sharePicker = readFileSync(
  join(__dirname, "../../../src/features/share/SharePicker.ts"),
  "utf8",
);

/** Each activity, service, receiver and provider tag: its name and attributes. */
function components(xml: string): Array<{ kind: string; name: string; tag: string }> {
  return [...xml.matchAll(/<(activity|service|receiver|provider)\b[^>]*>/g)].map((m) => ({
    kind: m[1]!,
    name: /android:name="([^"]*)"/.exec(m[0])?.[1] ?? "",
    tag: m[0],
  }));
}

const permission = (name: string): RegExp =>
  new RegExp(`<uses-permission\\s+android:name="android\\.permission\\.${name}"`);

describe("the Android manifest", () => {
  it("holds the Bluetooth permission a headset's mic needs in a call", () => {
    expect(manifest).toMatch(permission("BLUETOOTH_CONNECT"));
    // Android 11 and older read the old permission; it is capped there.
    expect(manifest).toMatch(
      /<uses-permission\s+android:name="android\.permission\.BLUETOOTH"\s+android:maxSdkVersion="30"/,
    );
  });

  it("holds the network state permission, so the WebView sees going offline", () => {
    expect(manifest).toMatch(permission("ACCESS_NETWORK_STATE"));
  });

  it("keeps the app's data out of backups and device transfers", () => {
    const application = /<application\b[^>]*>/.exec(manifest)?.[0] ?? "";
    expect(application).toContain('android:allowBackup="false"');
    expect(application).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
    for (const section of ["cloud-backup", "device-transfer"]) {
      const body = new RegExp(`<${section}>([\\s\\S]*?)</${section}>`).exec(extractionRules)?.[1];
      expect(body, section).toBeDefined();
      for (const domain of ["root", "file", "database", "sharedpref"]) {
        expect(body).toContain(`<exclude domain="${domain}" path="." />`);
        expect(body).toContain(`<exclude domain="device_${domain}" path="." />`);
      }
      expect(body).toContain('<exclude domain="external" path="." />');
    }
  });

  it("offers the app in the share sheet for one or several items of any type", () => {
    const activity = /<activity\b[\s\S]*?<\/activity>/.exec(manifest)?.[0] ?? "";
    for (const action of ["SEND", "SEND_MULTIPLE"]) {
      const filter = new RegExp(
        `<intent-filter>\\s*<action android:name="android\\.intent\\.action\\.${action}" />([\\s\\S]*?)</intent-filter>`,
      ).exec(activity)?.[1];
      expect(filter, action).toBeDefined();
      expect(filter).toContain('<category android:name="android.intent.category.DEFAULT" />');
      expect(filter).toContain('<data android:mimeType="*/*" />');
    }
  });

  it("takes pushes from the user's own push app, never through Google", () => {
    const service = /<service\s+android:name="\.OwnCordPushService"[\s\S]*?<\/service>/.exec(
      manifest,
    )?.[0];
    expect(service).toBeDefined();
    expect(service).toContain('android:exported="false"');
    expect(service).toContain(
      '<action android:name="org.unifiedpush.android.connector.PUSH_EVENT" />',
    );
    expect(gradle).toContain('implementation("org.unifiedpush.android:connector:');
    for (const google of ["firebase", "play-services", "com.google.gms", "embedded_fcm"]) {
      expect(gradle + manifest).not.toContain(google);
    }
  });

  it("takes in place every system change the WebView can, so none reloads the page mid-call", () => {
    const activity =
      /<activity\b[^>]*android:name="\.MainActivity"[^>]*>/.exec(manifest)?.[0] ?? "";
    const changes = /android:configChanges="([^"]*)"/.exec(activity)?.[1]?.split("|") ?? [];
    for (const change of [
      "orientation",
      "screenSize",
      "smallestScreenSize",
      "screenLayout",
      "uiMode",
      "locale",
      "keyboard",
      "keyboardHidden",
      // Font size, display size, bold text, a foldable's other screen and a
      // right-to-left language rebuilt the activity before.
      "density",
      "fontScale",
      "fontWeightAdjustment",
      "layoutDirection",
      "navigation",
      "touchscreen",
      "colorMode",
      "grammaticalGender",
    ]) {
      expect(changes, change).toContain(change);
    }
  });

  it("lets Take photo reach the camera app and hand the picture back", () => {
    const queries = /<queries>([\s\S]*?)<\/queries>/.exec(manifest)?.[1] ?? "";
    expect(queries).toContain('<action android:name="android.media.action.IMAGE_CAPTURE" />');
    // wry writes the capture to getExternalFilesDir(Pictures) and shares it
    // through this app's file provider.
    expect(filePaths).toMatch(/<external-files-path\s+name="camera"\s+path="Pictures\/"\s*\/>/);
  });

  it("exports only the launcher activity; every other component says exported=false", () => {
    const all = components(manifest);
    expect(all.map((c) => `${c.kind} ${c.name}`)).toEqual([
      "activity .MainActivity",
      "service .CallService",
      "service .OwnCordPushService",
      "receiver .CallActionReceiver",
      "provider androidx.core.content.FileProvider",
    ]);
    for (const c of all) {
      const exported = /android:exported="([^"]*)"/.exec(c.tag)?.[1];
      expect(exported, c.name).toBe(c.name === ".MainActivity" ? "true" : "false");
    }
  });

  it("lists the app in phone and tablet launchers only, never in Android TV ones", () => {
    const launcher =
      /<intent-filter>\s*<action android:name="android\.intent\.action\.MAIN" \/>([\s\S]*?)<\/intent-filter>/.exec(
        manifest,
      )?.[1] ?? "";
    expect([...launcher.matchAll(/<category android:name="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "android.intent.category.LAUNCHER",
    ]);
    // The app is built for touch; the Tauri template's TV entries stay out.
    expect(manifest).not.toMatch(/leanback/i);
  });

  it("makes an app that shares into OwnCord hold read access to what it shares", () => {
    const activity = components(manifest).find((c) => c.name === ".MainActivity")?.tag ?? "";
    expect(activity).toContain('android:requireContentUriPermissionFromCaller="read"');
  });

  it("hands out files only through grants on the private file provider", () => {
    const provider = components(manifest).find((c) => c.kind === "provider")?.tag ?? "";
    expect(provider).toContain('android:grantUriPermissions="true"');
    expect(provider).toContain('android:authorities="${applicationId}.fileprovider"');
  });

  it("allows plain http in a release build to the loopback proxies only", () => {
    const application = /<application\b[^>]*>/.exec(manifest)?.[0] ?? "";
    expect(application).toContain('android:networkSecurityConfig="@xml/network_security_config"');
    // The manifest's cleartext flag is "false" by default and "true" in debug only.
    const placeholders = [
      ...gradle.matchAll(/manifestPlaceholders\["usesCleartextTraffic"\] = "(\w+)"/g),
    ].map((m) => m[1]);
    expect(placeholders).toEqual(["false", "true"]);
    const defaults = /defaultConfig \{[\s\S]*?\n {4}\}/.exec(gradle)?.[0] ?? "";
    expect(defaults).toContain('manifestPlaceholders["usesCleartextTraffic"] = "false"');
    const debug = /getByName\("debug"\) \{[\s\S]*?\n {8}\}/.exec(gradle)?.[0] ?? "";
    expect(debug).toContain('manifestPlaceholders["usesCleartextTraffic"] = "true"');
    const base = /<base-config\b[^>]*>/.exec(networkConfig)?.[0] ?? "";
    expect(base).toContain('cleartextTrafficPermitted="false"');
    const domainConfigs = [...networkConfig.matchAll(/<domain-config\b[\s\S]*?<\/domain-config>/g)];
    expect(domainConfigs).toHaveLength(1);
    const domains = [
      ...domainConfigs[0]![0].matchAll(/<domain includeSubdomains="(\w+)">([^<]*)<\/domain>/g),
    ].map((m) => `${m[2]} ${m[1]}`);
    expect(domains).toEqual(["127.0.0.1 false", "localhost false", "tauri.localhost true"]);
    expect(networkConfig).not.toMatch(/<trust-anchors|<debug-overrides|overridePins/);
  });

  it("the Send to sheet names the same share limit as the plugin", () => {
    const native = /const val MAX_FILES = (\d+)/.exec(shareIn)?.[1];
    const page = /const SHARE_MAX_FILES = (\d+);/.exec(sharePicker)?.[1];
    expect(native).toBeDefined();
    expect(page).toBe(native);
  });
});
