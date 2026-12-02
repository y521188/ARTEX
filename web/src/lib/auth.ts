const TOKEN_KEY = "artex_token";
const COOKIE_MAX_AGE = 7 * 24 * 60 * 60; // 7 days (seconds)

// JWT payloads are base64url-encoded UTF-8 JSON. atob() returns a Latin-1 byte
// string, which mangles non-ASCII names (e.g. CJK Windows account names), so
// decode the bytes explicitly as UTF-8 before parsing.
function decodeJWTPayload(part: string): string {
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export interface CurrentUser {
  id: string;
  name: string;
  username: string;
  email: string;
  avatar: string;
  role: string;
  // Local (loopback-only) console: the identity is the OS account running the
  // server. Password-only actions are hidden for this mode.
  local: boolean;
}

export const auth = {
  getToken(): string | null {
    if (typeof window === "undefined") return null;
    // Mock demo: no real login; return a fake token so the route guard allows going straight into the main UI.
    return localStorage.getItem(TOKEN_KEY) ?? (process.env.NEXT_PUBLIC_MOCK === "1" ? "mock-demo" : null);
  },

  setToken(token: string): void {
    localStorage.setItem(TOKEN_KEY, token);
    // Also write a cookie for the Next.js route guard (src/proxy.ts), which only
    // checks that it is present. It holds a marker, not the token: the API takes
    // the session from the Authorization header only, and a cookie the browser
    // sends on its own must not carry a credential.
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${TOKEN_KEY}=1; path=/; max-age=${COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
  },

  clearToken(): void {
    localStorage.removeItem(TOKEN_KEY);
    document.cookie = `${TOKEN_KEY}=; path=/; max-age=0`;
  },

  // Parse the current user from the JWT payload's sub field; display only, no signature verification.
  getCurrentUser(): CurrentUser | null {
    const token = this.getToken();
    if (!token) return null;
    try {
      const parts = token.split(".");
      if (parts.length !== 3) return null;
      const payload = JSON.parse(decodeJWTPayload(parts[1]));
      const username: string = payload.sub ?? "ARTEX";
      return {
        id: "1",
        name: username,
        username,
        email: "",
        avatar: "",
        role: "operator",
        local: payload.local === true,
      };
    } catch {
      return null;
    }
  },
};
