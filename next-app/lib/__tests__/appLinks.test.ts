import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_LINK_PATHS, appleAppSiteAssociation, assetLinks, siteWorld, type SiteWorld } from "@/lib/appLinks";
import { config } from "@/middleware";

/** The app's own half of the handshake, which has to name the same paths (OSO-1010). */
const appJson = JSON.parse(readFileSync(join(__dirname, "../../../mobile/app.json"), "utf8")).expo;

describe("app links", () => {
  it("claims the same domain and paths as the app", () => {
    expect(appJson.ios.associatedDomains).toEqual(["applinks:app.theta.dk", "webcredentials:app.theta.dk"]);
    const [filter] = appJson.android.intentFilters;
    expect(filter.autoVerify).toBe(true);
    const data = filter.data as { host: string; path?: string; pathPrefix?: string }[];
    expect(new Set(data.map((d) => d.host))).toEqual(new Set(["app.theta.dk"]));
    expect(data.filter((d) => d.path).map((d) => d.path)).toEqual(["/"]);
    expect(data.filter((d) => d.pathPrefix).map((d) => d.pathPrefix)).toEqual([...APP_LINK_PATHS]);
  });

  it("never hands the app a link that signs in the browser", () => {
    const claimed = appleAppSiteAssociation().applinks.details[0].components.map((c) => c["/"]);
    for (const p of ["/login/link/x", "/adgang/x", "/u/password-reset/x", "/login/opret-konto/x", "/email-indstillinger/x", "/verificer", "/api/v1/x", "/om", "/privatlivspolitik", "/boernesikkerhed", "/uploads/x.pdf"]) {
      expect(claimed.some((c) => c === p || (c.endsWith("/*") && p.startsWith(c.slice(0, -1))))).toBe(false);
    }
  });

  it("opens invitations in the app on both platforms (OSO-1055)", () => {
    expect(APP_LINK_PATHS).toContain("/invitationer");
    const claimed = appleAppSiteAssociation().applinks.details[0].components.map((c) => c["/"]);
    expect(claimed).toContain("/invitationer/*");
  });

  it("names the store app on both platforms", () => {
    expect(appleAppSiteAssociation().applinks.details[0].appIDs).toContain("7Y6NFV2L2R.dk.theta.app");
    expect(assetLinks()[0].target.package_name).toBe("dk.theta.app");
  });

  it("shares saved logins within one world: the real site with the store app, a dev box with its dev build", () => {
    const sharing = (world: SiteWorld) =>
      assetLinks(world)
        .filter((l) => l.relation.includes("delegate_permission/common.get_login_creds"))
        .map((l) => l.target.package_name);
    expect(sharing("real")).toEqual(["dk.theta.app"]);
    expect(sharing("dev")).toEqual(["dk.theta.app.dev"]);
    expect(sharing("other")).toEqual(["dk.theta.app"]);
    expect(appleAppSiteAssociation("real").webcredentials.apps).toEqual(["7Y6NFV2L2R.dk.theta.app"]);
    expect(appleAppSiteAssociation("other").webcredentials.apps).toEqual(["7Y6NFV2L2R.dk.theta.app.dev"]);
    // The real site's statements are what they were (Play and upload key, links and logins together).
    expect(assetLinks("real")).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
        target: {
          namespace: "android_app",
          package_name: "dk.theta.app",
          sha256_cert_fingerprints: [
            "2D:BE:12:1C:5E:52:EA:C2:B1:40:63:51:98:31:C1:19:64:F8:BB:78:F6:06:30:6A:A3:D9:88:E8:6D:98:C5:2A",
            "37:69:53:F7:6D:33:C5:1F:A5:C4:BC:A1:08:6C:48:DE:CF:C5:18:95:02:51:23:2E:1C:CE:6E:E3:EB:07:A4:BC",
          ],
        },
      },
    ]);
    // Links open in the store app only, on every host.
    for (const world of ["real", "dev", "other"] as const) {
      expect(assetLinks(world).filter((l) => l.relation.includes("delegate_permission/common.handle_all_urls")).map((l) => l.target.package_name)).toEqual(["dk.theta.app"]);
    }
  });

  it("lets a build signed with the EAS upload key use stage's logins and passkeys, and not a store install (OSO-2225)", () => {
    const logins = assetLinks("other").filter((l) => l.relation.includes("delegate_permission/common.get_login_creds"));
    expect(logins).toEqual([
      {
        relation: ["delegate_permission/common.get_login_creds"],
        target: {
          namespace: "android_app",
          package_name: "dk.theta.app",
          // android:apk-key-hash:N2lT920zxR-lxLyhCGxI3s_FGJUCUSMuHM5u4-sHpLw, as colon hex.
          sha256_cert_fingerprints: [
            Buffer.from("N2lT920zxR-lxLyhCGxI3s_FGJUCUSMuHM5u4-sHpLw", "base64url").toString("hex").toUpperCase().match(/../g)!.join(":"),
          ],
        },
      },
    ]);
  });

  it("tells the real site from a dev box and from any other host", () => {
    expect(siteWorld("app.theta.dk")).toBe("real");
    expect(siteWorld("dev-box.theta.dk")).toBe("dev");
    expect(siteWorld("stage.theta.dk")).toBe("other");
    expect(siteWorld("localhost:3000")).toBe("other");
    expect(siteWorld(null)).toBe("other");
  });

  it("is never sent through the middleware's login redirect", () => {
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    expect(matcher.test("/.well-known/apple-app-site-association")).toBe(false);
    expect(matcher.test("/.well-known/assetlinks.json")).toBe(false);
    expect(matcher.test("/.well-known/security.txt")).toBe(false);
  });
});
