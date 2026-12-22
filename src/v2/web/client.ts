/**
 * Zero-dependency client JavaScript served from `/v2/ui/assets/app.js`.
 * Powers theme/density persistence, mobile drawer, `/` & `Cmd+K` Milestone Finder,
 * inline Control Plane actions (Candles, Approvals, Djinn steering, Branch handoff,
 * write-only Key vault, live `/v2/models` catalog + 1-click remaps, DuckDB SQL),
 * and live `/v2/mcp/events/stream` SSE refresh notices.
 */

export const LUT_GHOLEIN_CLIENT_JS = `(() => {
  const esc = (s) => String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

  const setCookie = (name, value) => {
    document.cookie = name + "=" + encodeURIComponent(value) + "; path=/; max-age=31536000; SameSite=Lax";
  };

  // Theme & density toggles
  const themeColorEl = document.getElementById("theme-color");
  const daylight = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: light)") : null;
  const syncThemeColor = () => {
    if (!themeColorEl) return;
    const theme = document.documentElement.getAttribute("data-theme") || "dark";
    const isLight = theme === "light" || (theme === "system" && daylight !== null && daylight.matches);
    themeColorEl.setAttribute("content", isLight ? "#e3d4ae" : "#0f0b07");
  };
  syncThemeColor();
  if (daylight && typeof daylight.addEventListener === "function") daylight.addEventListener("change", syncThemeColor);
  document.querySelectorAll("[data-cycle-theme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const root = document.documentElement;
      const cur = root.getAttribute("data-theme") || "dark";
      const next = cur === "dark" ? "light" : cur === "light" ? "system" : "dark";
      root.setAttribute("data-theme", next);
      setCookie("darius_theme", next);
      syncThemeColor();
    });
  });
  document.querySelectorAll("[data-toggle-density]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const root = document.documentElement;
      const cur = root.getAttribute("data-density") || "normal";
      const next = cur === "compact" ? "normal" : "compact";
      root.setAttribute("data-density", next);
      setCookie("darius_density", next);
    });
  });

  // Mobile drawer
  const rail = document.getElementById("nav-rail");
  const scrim = document.querySelector(".rail-scrim");
  let railOpener = null;
  // While the drawer is open, keyboard focus stays inside it.
  const setPageInert = (on) => {
    document.querySelectorAll(".mbar, .wa, .tabbar").forEach((el) => { el.inert = on; });
  };
  const closeRail = () => {
    if (scrim) scrim.classList.remove("open");
    if (!rail || !rail.classList.contains("open")) return;
    rail.classList.remove("open");
    setPageInert(false);
    if (railOpener) {
      railOpener.setAttribute("aria-expanded", "false");
      railOpener.focus({ preventScroll: true });
      railOpener = null;
    }
  };
  document.querySelectorAll("[data-toggle-rail]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!rail || !scrim) return;
      if (rail.classList.contains("open")) { closeRail(); return; }
      rail.classList.add("open");
      setPageInert(true);
      scrim.classList.add("open");
      railOpener = btn;
      btn.setAttribute("aria-expanded", "true");
      const closeBtn = rail.querySelector("[data-close-rail]");
      if (closeBtn) closeBtn.focus({ preventScroll: true });
    });
  });
  document.querySelectorAll("[data-close-rail]").forEach((btn) => {
    btn.addEventListener("click", closeRail);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && rail && rail.classList.contains("open")) {
      closeRail();
    }
  });
  document.querySelectorAll("[data-reload-page]").forEach((btn) => {
    btn.addEventListener("click", () => window.location.reload());
  });

  // Milestone Finder (<dialog>) with / and Cmd+K / Ctrl+K
  const dlg = document.getElementById("milestone-finder");
  const finderInput = document.getElementById("finder-input");
  const finderResults = document.getElementById("finder-results");
  const finderDataEl = document.getElementById("finder-data");
  let finderData = { scopeLabel: "Fleet", lastWorkedOn: [], newest: [], all: [] };
  if (finderDataEl && finderDataEl.textContent) {
    try { finderData = JSON.parse(finderDataEl.textContent); } catch {}
  }

  let activeIdx = 0;
  let renderedAnchors = [];

  const renderFinderGroup = (label, list) => {
    if (!list || list.length === 0) return "";
    return '<div class="finder-group">' + esc(label) + '</div>' + list.map((m) => {
      const href = "/v2/ui/w/" + encodeURIComponent(m.wsSlug) + "/milestones/" + encodeURIComponent(m.slug);
      return '<a class="finder-item" href="' + href + '">'
        + '<span class="ms-num">M' + esc(m.number) + '</span>'
        + '<span class="finder-body"><span class="ms-title">' + esc(m.title) + '</span><span class="ms-sum block">' + esc(m.summary) + '</span></span>'
        + '<span class="muted mono finder-ws">' + esc(m.wsSlug) + '</span>'
        + '</a>';
    }).join("");
  };

  const updateActiveRow = () => {
    renderedAnchors.forEach((a, i) => a.classList.toggle("active", i === activeIdx));
    const current = renderedAnchors[activeIdx];
    if (current) current.scrollIntoView({ block: "nearest" });
  };

  const renderFinder = (rawQ) => {
    if (!finderResults) return;
    const q = (rawQ || "").trim().toLowerCase();
    let html = "";
    if (!q) {
      html += renderFinderGroup("Last worked on", finderData.lastWorkedOn);
      html += renderFinderGroup("Newest", finderData.newest);
    } else {
      const terms = q.split(/\\s+/).filter(Boolean);
      const hits = (finderData.all || []).filter((m) => {
        const hay = ("m" + m.number + " " + m.slug + " " + m.title + " " + m.summary + " " + m.wsSlug + " " + m.wsName).toLowerCase();
        return terms.every((t) => hay.includes(t));
      }).slice(0, 30);
      html = hits.length > 0
        ? renderFinderGroup("Matches (" + hits.length + ")", hits)
        : '<div class="finder-group">No matching milestones</div>';
    }
    finderResults.innerHTML = html || '<div class="finder-group">No milestones synced yet</div>';
    renderedAnchors = Array.from(finderResults.querySelectorAll("a.finder-item"));
    activeIdx = 0;
    updateActiveRow();
  };

  const openFinder = () => {
    if (!dlg || typeof dlg.showModal !== "function") return;
    closeRail();
    renderFinder("");
    dlg.showModal();
    if (finderInput) { finderInput.value = ""; finderInput.focus(); }
  };

  document.querySelectorAll("[data-open-finder]").forEach((btn) => btn.addEventListener("click", openFinder));
  document.querySelectorAll("[data-close-finder]").forEach((btn) => btn.addEventListener("click", () => dlg && dlg.close()));
  if (dlg) {
    dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  }
  if (finderInput) {
    finderInput.addEventListener("input", () => renderFinder(finderInput.value));
    finderInput.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (renderedAnchors.length > 0) { activeIdx = (activeIdx + 1) % renderedAnchors.length; updateActiveRow(); }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (renderedAnchors.length > 0) { activeIdx = (activeIdx - 1 + renderedAnchors.length) % renderedAnchors.length; updateActiveRow(); }
      } else if (e.key === "Enter" && renderedAnchors[activeIdx]) {
        e.preventDefault();
        window.location.href = renderedAnchors[activeIdx].getAttribute("href");
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    const tag = (e.target && e.target.tagName) ? e.target.tagName : "";
    const inField = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openFinder();
    } else if (e.key === "/" && !inField && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      openFinder();
    }
  });

  // Helper for JSON API calls with clear status feedback
  const setMsg = (el, text, kind) => {
    if (!el) return;
    const inline = String(el.className || "").includes("dj-inline-msg") ? " dj-inline-msg" : "";
    el.textContent = text;
    el.className = "status-msg" + inline + (kind ? " " + kind : "");
  };

  // A decided card settles out of the list, then the page loads the new state.
  const RESOLVE_MS = 620;
  const resolveAndReload = (el) => {
    const card = el.closest(".att, .approve-card");
    if (card && card.classList) card.classList.add("is-resolved");
    const label = el.querySelector(".hold-label > span");
    if (label) label.textContent = "Done";
    setTimeout(() => window.location.reload(), RESOLVE_MS);
  };

  const apiJson = async (url, method, body) => {
    const res = await fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch { json = { ok: false, error: text || ("HTTP " + res.status) }; }
    return { status: res.status, ok: res.ok, json };
  };

  // WebAuthn Passkey helpers (zero dependencies; ES256 and EdDSA)
  const b64UrlToBytes = (b64u) => {
    const clean = String(b64u || "").replaceAll("-", "+").replaceAll("_", "/");
    const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
    const bin = atob(clean + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  };

  const bytesToB64Url = (input) => {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  };

  const spkiDerToPem = (buf) => {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    const b64 = btoa(bin);
    const lines = [];
    for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64));
    return "-----BEGIN PUBLIC KEY-----\\n" + lines.join("\\n") + "\\n-----END PUBLIC KEY-----\\n";
  };

  const coseAlgToName = (alg) => {
    if (alg === -7) return "ES256";
    if (alg === -8) return "EdDSA";
    throw new Error("Unsupported passkey algorithm (COSE " + String(alg) + "); expected ES256 (-7) or EdDSA (-8).");
  };

  const ensureWebAuthnSupport = () => {
    if (!window.isSecureContext) {
      throw new Error("WebAuthn passkeys require HTTPS (or localhost).");
    }
    if (typeof window.PublicKeyCredential === "undefined" || !navigator.credentials) {
      throw new Error("This browser does not support WebAuthn passkeys.");
    }
  };

  let cachedPasskeyPolicy = null;
  const passkeyConfigEl = document.getElementById("passkey-config");
  if (passkeyConfigEl && passkeyConfigEl.textContent) {
    try { cachedPasskeyPolicy = JSON.parse(passkeyConfigEl.textContent); } catch {}
  }

  const getPasskeyPolicy = async (forceRefresh) => {
    if (!forceRefresh && cachedPasskeyPolicy) return cachedPasskeyPolicy;
    const out = await apiJson("/v2/auth/passkeys", "GET");
    if (!out.ok) {
      throw new Error(out.json.error || ("Failed to load passkey policy (HTTP " + out.status + ")"));
    }
    const creds = Array.isArray(out.json.credentials) ? out.json.credentials : [];
    cachedPasskeyPolicy = {
      requirePasskeyForApprove: out.json.requirePasskeyForApprove === true,
      rpId: out.json.rpId || window.location.hostname,
      bootstrapConfigured: out.json.bootstrapConfigured === true,
      canStepUp: out.json.canStepUp !== false,
      credentialIds: creds.map((c) => c.id).filter(Boolean),
    };
    return cachedPasskeyPolicy;
  };

  const buildDescriptorList = (ids) => {
    const list = [];
    for (const id of ids || []) {
      try {
        const bytes = b64UrlToBytes(id);
        if (bytes.length > 0) list.push({ type: "public-key", id: bytes });
      } catch {}
    }
    return list;
  };

  const signPasskeyChallenge = async (purpose, bindingFields, policy) => {
    ensureWebAuthnSupport();
    const chRes = await apiJson("/v2/auth/passkeys/challenge", "POST", { purpose, bindingFields });
    if (!chRes.ok || !chRes.json.challengeB64Url) {
      throw new Error(chRes.json.error || ("Failed to request passkey challenge (HTTP " + chRes.status + ")"));
    }
    const allowCredentials = buildDescriptorList(policy.credentialIds);
    const publicKey = {
      challenge: b64UrlToBytes(chRes.json.challengeB64Url),
      rpId: chRes.json.rpId || policy.rpId || window.location.hostname,
      userVerification: "required",
      timeout: 60000,
    };
    if (allowCredentials.length > 0) publicKey.allowCredentials = allowCredentials;
    const assertion = await navigator.credentials.get({ publicKey });
    if (!assertion || !assertion.response) {
      throw new Error("Passkey verification was cancelled.");
    }
    return {
      challengeB64Url: chRes.json.challengeB64Url,
      expectedOrigin: window.location.origin,
      passkeyAssertion: {
        credentialId: assertion.id,
        clientDataJsonB64Url: bytesToB64Url(assertion.response.clientDataJSON),
        authenticatorDataB64Url: bytesToB64Url(assertion.response.authenticatorData),
        signatureB64Url: bytesToB64Url(assertion.response.signature),
      },
    };
  };

  const withPasskeyStepUp = async (bindingFields, body, msgEl) => {
    const policy = await getPasskeyPolicy(false);
    if (!policy.requirePasskeyForApprove) return body;
    if (!policy.canStepUp) {
      throw new Error("This device is not permitted to step up with a passkey.");
    }
    if (!policy.credentialIds || policy.credentialIds.length === 0) {
      throw new Error("No passkey enrolled yet. Enroll your first passkey under Models & Keys -> Passkeys.");
    }
    setMsg(msgEl, "Confirm with your passkey...", "");
    const signed = await signPasskeyChallenge("approve", bindingFields, policy);
    return { ...body, ...signed };
  };

  const selectedWsId = (selectEl) => {
    if (!selectEl || selectEl.selectedIndex < 0) return null;
    const opt = selectEl.options[selectEl.selectedIndex];
    if (!opt) return null;
    const raw = (opt.getAttribute("data-ws-id") || "").trim();
    return raw.length > 0 ? raw : null;
  };

  // Passkey enrollment & revocation on /v2/ui/settings/models#passkeys
  const passkeyEnrollForm = document.getElementById("passkey-enroll-form");
  if (passkeyEnrollForm) {
    passkeyEnrollForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const labelEl = document.getElementById("pk-label");
      const bootstrapEl = document.getElementById("pk-bootstrap");
      const submitBtn = document.getElementById("pk-enroll-btn");
      const msg = document.getElementById("pk-msg");
      const label = labelEl ? labelEl.value.trim() : "";
      const bootstrapSecret = bootstrapEl ? bootstrapEl.value.trim() : "";
      if (!label) { setMsg(msg, "Enter a label for this passkey (for example Pixel 10a or Laptop).", "err"); return; }

      if (submitBtn) submitBtn.disabled = true;
      try {
        ensureWebAuthnSupport();
        const policy = await getPasskeyPolicy(true);
        const isFirst = policy.credentialIds.length === 0;
        if (isFirst && !bootstrapSecret) {
          throw new Error("Enter the server PASSKEY_BOOTSTRAP_SECRET to enroll your first passkey.");
        }
        setMsg(msg, "Requesting registration challenge...", "");
        const createCh = await apiJson("/v2/auth/passkeys/challenge", "POST", {
          purpose: "register",
          bindingFields: { operation: "passkey.register.create", label },
        });
        if (!createCh.ok || !createCh.json.challengeB64Url) {
          throw new Error(createCh.json.error || ("Challenge request failed (HTTP " + createCh.status + ")"));
        }
        const rpId = createCh.json.rpId || policy.rpId || window.location.hostname;
        const userId = new Uint8Array(16);
        crypto.getRandomValues(userId);
        setMsg(msg, "Touch your authenticator to create the new passkey...", "");
        const created = await navigator.credentials.create({
          publicKey: {
            challenge: b64UrlToBytes(createCh.json.challengeB64Url),
            rp: { name: "darius", id: rpId },
            user: { id: userId, name: "operator@" + rpId, displayName: "darius Operator" },
            pubKeyCredParams: [
              { type: "public-key", alg: -7 },
              { type: "public-key", alg: -8 },
            ],
            authenticatorSelection: {
              userVerification: "required",
              residentKey: "preferred",
            },
            excludeCredentials: buildDescriptorList(policy.credentialIds),
            attestation: "none",
            timeout: 60000,
          },
        });
        if (!created || !created.response) {
          throw new Error("Passkey creation was cancelled.");
        }
        if (typeof created.response.getPublicKey !== "function" || typeof created.response.getPublicKeyAlgorithm !== "function") {
          throw new Error("This browser does not expose SPKI public keys from WebAuthn registration.");
        }
        const spki = created.response.getPublicKey();
        if (!spki) {
          throw new Error("Authenticator did not return a public key.");
        }
        const algorithm = coseAlgToName(created.response.getPublicKeyAlgorithm());
        const publicKeyPem = spkiDerToPem(spki);
        const payload = {
          id: created.id,
          label,
          algorithm,
          publicKeyPem,
        };
        if (isFirst) {
          payload.bootstrapSecret = bootstrapSecret;
        } else {
          setMsg(msg, "New passkey created. Confirm with an existing passkey to authorize enrollment...", "");
          const signed = await signPasskeyChallenge(
            "register",
            {
              operation: "passkey.register",
              id: created.id,
              algorithm,
              publicKeyPem,
              label,
            },
            policy,
          );
          payload.challengeB64Url = signed.challengeB64Url;
          payload.expectedOrigin = signed.expectedOrigin;
          payload.existingPasskeyAssertion = signed.passkeyAssertion;
        }
        const res = await apiJson("/v2/auth/passkeys/register/verify", "POST", payload);
        if (bootstrapEl) bootstrapEl.value = "";
        if (!res.ok) {
          throw new Error(res.json.error || ("Enrollment failed (HTTP " + res.status + ")"));
        }
        setMsg(msg, "Passkey enrolled (" + label + ", " + algorithm + "). Reloading...", "ok");
        setTimeout(() => window.location.reload(), 500);
      } catch (err) {
        if (bootstrapEl) bootstrapEl.value = "";
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  document.querySelectorAll("[data-revoke-passkey]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-id") || "";
      const label = btn.getAttribute("data-label") || id;
      const msg = document.getElementById("pk-msg");
      if (!id) return;
      btn.disabled = true;
      try {
        const body = await withPasskeyStepUp({ operation: "passkey.revoke", credentialId: id }, {}, msg);
        const res = await apiJson("/v2/auth/passkeys/" + encodeURIComponent(id), "DELETE", body);
        if (!res.ok) {
          throw new Error(res.json.error || ("Revoke failed (HTTP " + res.status + ")"));
        }
        setMsg(msg, "Passkey revoked (" + label + "). Reloading...", "ok");
        setTimeout(() => window.location.reload(), 450);
      } catch (err) {
        btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  // Inline Candle actions
  document.querySelectorAll("[data-candle-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const form = btn.closest("[data-candle-box]");
      if (!form) return;
      const ws = form.getAttribute("data-ws") || "";
      const key = form.getAttribute("data-key") || "";
      const action = btn.getAttribute("data-candle-action") || "accept";
      const noteEl = form.querySelector("input[name=note]");
      const note = noteEl ? noteEl.value.trim() : "";
      const msg = form.querySelector("[data-msg]");
      if (action === "answer" && !note) {
        setMsg(msg, "Enter a ruling note before clicking Answer.", "err");
        return;
      }
      const op = action === "answer" ? "candle.answer" : action === "accept" ? "candle.accept" : "candle.out";
      btn.disabled = true;
      try {
        const baseBody = { workspaceId: ws, key, action, note: note || null };
        const reqBody = await withPasskeyStepUp(
          { operation: op, workspaceId: ws, key, action, note: note || null },
          baseBody,
          msg,
        );
        const out = await apiJson("/v2/candles/action", "POST", reqBody);
        btn.disabled = false;
        if (!out.ok) {
          setMsg(msg, out.json.error || ("HTTP " + out.status), "err");
          return;
        }
        setMsg(msg, "Candle updated (" + action + ").", "ok");
        resolveAndReload(btn);
      } catch (err) {
        btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  // 1-second hold-to-confirm guard for Lut Gholein confirm buttons ([data-hold-confirm]).
  // The button fills, its label says "Keep holding", and the card edge repeats the progress
  // because a thumb covers the button on a phone.
  const findHoldMsgEl = (btn) => {
    const scope = btn.closest("form, [data-approval-box], [data-candle-box], [data-handoff-box], .approve-card");
    return scope ? scope.querySelector("[data-msg]") : null;
  };
  document.querySelectorAll("[data-hold-confirm]").forEach((btn) => {
    const rawMs = Number(btn.getAttribute("data-hold-confirm") || "1000");
    const holdMs = Number.isFinite(rawMs) && rawMs >= 200 ? rawMs : 1000;
    btn.style.setProperty("--hold-ms", String(holdMs) + "ms");
    const card = btn.closest(".att, .approve-card");
    if (card && card.style) {
      card.style.setProperty("--hold-ms", String(holdMs) + "ms");
    }
    const labelEl = btn.querySelector(".hold-label > span");
    const restLabel = labelEl ? labelEl.textContent : "";
    const setHolding = (on) => {
      btn.classList.toggle("is-holding", on);
      if (card && card.classList) card.classList.toggle("hold-active", on);
      if (!labelEl) return;
      // Lock the size first so the shorter label does not move the button under the thumb.
      const height = btn.offsetHeight;
      btn.style.width = on ? String(btn.offsetWidth) + "px" : "";
      btn.style.minHeight = on ? String(height) + "px" : "";
      labelEl.textContent = on ? "Keep holding" : restLabel;
    };
    let holdTimer = null;
    let holding = false;
    let justCompletedAt = 0;

    const cancelHold = (showHint) => {
      if (holdTimer !== null) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      const wasHolding = holding;
      holding = false;
      if (wasHolding) setHolding(false);
      if (showHint && wasHolding) {
        setMsg(findHoldMsgEl(btn), "Hold for 1 second to confirm.", "");
      }
    };

    const completeHold = () => {
      holdTimer = null;
      holding = false;
      justCompletedAt = Date.now();
      setHolding(false);
      btn.classList.add("is-confirmed");
      btn.dataset.holdArmed = "1";
      try {
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(25);
        }
      } catch {}
      const form = btn.form || btn.closest("form");
      if (btn.type === "submit" && form) {
        if (typeof form.requestSubmit === "function") form.requestSubmit(btn);
        else btn.click();
      } else {
        btn.click();
      }
      setTimeout(() => {
        if (!btn.disabled) btn.classList.remove("is-confirmed");
      }, 1200);
    };

    const startHold = () => {
      if (btn.disabled || holding) return;
      holding = true;
      btn.classList.remove("is-confirmed");
      // Force reflow so rapid retries restart the linear progress bar cleanly.
      void btn.offsetWidth;
      setMsg(findHoldMsgEl(btn), "", "");
      setHolding(true);
      holdTimer = setTimeout(completeHold, holdMs);
    };

    btn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });
    btn.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      startHold();
    });
    btn.addEventListener("pointerup", () => cancelHold(true));
    btn.addEventListener("pointercancel", () => cancelHold(true));
    btn.addEventListener("pointerleave", () => cancelHold(false));
    btn.addEventListener("blur", () => cancelHold(false));
    btn.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
        e.preventDefault();
        startHold();
      }
    });
    btn.addEventListener("keyup", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        cancelHold(true);
      }
    });
    // Capture click so a short tap (or the trailing synthetic click after a completed hold)
    // cannot fire early or double-submit.
    btn.addEventListener(
      "click",
      (e) => {
        if (btn.dataset.holdArmed === "1") {
          btn.dataset.holdArmed = "";
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        if (Date.now() - justCompletedAt > 800) {
          setMsg(findHoldMsgEl(btn), "Hold for 1 second to confirm.", "");
        }
      },
      true,
    );

    const parentForm = btn.form || btn.closest("form");
    if (btn.type === "submit" && parentForm && !parentForm.dataset.holdGuardBound) {
      parentForm.dataset.holdGuardBound = "1";
      parentForm.addEventListener(
        "submit",
        (e) => {
          const submitHoldBtn = parentForm.querySelector("[data-hold-confirm][type=submit]");
          if (!submitHoldBtn) return;
          if (submitHoldBtn.dataset.holdArmed === "1") {
            submitHoldBtn.dataset.holdArmed = "";
            return;
          }
          e.preventDefault();
          e.stopImmediatePropagation();
          setMsg(findHoldMsgEl(submitHoldBtn), "Hold the button for 1 second to confirm.", "");
        },
        true,
      );
    }
  });

  // QR Handoff confirmation ([data-handoff-box])
  document.querySelectorAll("[data-handoff-decision]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const box = btn.closest("[data-handoff-box]");
      if (!box) return;
      const id = box.getAttribute("data-id") || "";
      const kind = box.getAttribute("data-kind") || "";
      const wsRaw = (box.getAttribute("data-ws") || "").trim();
      const wsId = wsRaw.length > 0 ? wsRaw : null;
      const requireVerify = box.getAttribute("data-require-verify") === "1";
      const codeInput = box.querySelector("input[name=verifyCode]");
      const verifyCode = requireVerify
        ? (codeInput ? codeInput.value.trim() : "")
        : (box.getAttribute("data-code") || "");
      const decision = btn.getAttribute("data-handoff-decision") || "denied";
      const msg = box.querySelector("[data-msg]");
      if (requireVerify && decision === "approved" && !verifyCode) {
        setMsg(msg, "Enter the 6-character verify code shown in your terminal first.", "err");
        return;
      }
      btn.disabled = true;
      try {
        const baseBody =
          requireVerify && decision === "approved"
            ? { decision, verifyCode, requireVerifyCode: true }
            : { decision };
        const reqBody = await withPasskeyStepUp(
          { operation: "handoff.confirm", handoffId: id, decision, kind, workspaceId: wsId, verifyCode },
          baseBody,
          msg,
        );
        const out = await apiJson("/v2/handoffs/" + encodeURIComponent(id) + "/confirm", "POST", reqBody);
        btn.disabled = false;
        if (!out.ok) {
          setMsg(msg, out.json.error || ("HTTP " + out.status), "err");
          return;
        }
        setMsg(msg, decision === "approved" ? "Confirmed! Your terminal will finish automatically." : "Request denied.", "ok");
        resolveAndReload(btn);
      } catch (err) {
        btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  // Paired device token revocation ([data-revoke-token])
  document.querySelectorAll("[data-revoke-token]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tokenId = (btn.getAttribute("data-revoke-token") || "").trim();
      const label = (btn.getAttribute("data-token-label") || "").trim();
      const wsRaw = (btn.getAttribute("data-token-ws") || "").trim();
      const wsId = wsRaw.length > 0 ? wsRaw : null;
      const msg = document.getElementById("tok-msg");
      if (!tokenId) return;
      btn.disabled = true;
      try {
        const reqBody = await withPasskeyStepUp(
          { operation: "token.revoke", tokenId, label, workspaceId: wsId },
          {},
          msg,
        );
        const out = await apiJson("/v2/tokens/" + encodeURIComponent(tokenId), "DELETE", reqBody);
        if (!out.ok) {
          btn.disabled = false;
          setMsg(msg, out.json.error || ("HTTP " + out.status), "err");
          return;
        }
        setMsg(msg, "Token '" + label + "' revoked immediately. Reloading...", "ok");
        setTimeout(() => window.location.reload(), 450);
      } catch (err) {
        btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  // Inline Approval actions
  document.querySelectorAll("[data-approval-decision]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const box = btn.closest("[data-approval-box]");
      if (!box) return;
      const id = box.getAttribute("data-id") || "";
      const ws = box.getAttribute("data-ws") || "";
      const payloadSha = (box.getAttribute("data-payload-sha") || "").trim();
      const decision = btn.getAttribute("data-approval-decision") || "denied";
      const noteEl = box.querySelector("input[name=note]");
      const note = noteEl ? noteEl.value.trim() : "";
      const msg = box.querySelector("[data-msg]");
      btn.disabled = true;
      try {
        const bindingFields = payloadSha
          ? { operation: "approval.resolve", approvalId: id, workspaceId: ws, decision, note: note || null, payloadSha256: payloadSha }
          : { operation: "approval.resolve", approvalId: id, workspaceId: ws, decision, note: note || null };
        const baseBody = { decision, note: note || null };
        const reqBody = decision === "approved"
          ? await withPasskeyStepUp(bindingFields, baseBody, msg)
          : baseBody;
        const out = await apiJson("/v2/approvals/" + encodeURIComponent(id) + "/resolve", "POST", reqBody);
        btn.disabled = false;
        if (!out.ok) {
          setMsg(msg, out.json.error || ("HTTP " + out.status), "err");
          return;
        }
        setMsg(msg, "Approval " + decision + ".", "ok");
        resolveAndReload(btn);
      } catch (err) {
        btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  // Workspace Adoption & Creation (with WebAuthn passkey step-up when required)
  const insecureWsWarn = document.querySelector("[data-ws-insecure-warn]");
  if (insecureWsWarn && !window.isSecureContext) {
    insecureWsWarn.hidden = false;
  }

  const createWorkspaceViaApi = async (fields, msgEl) => {
    const bindingFields = {
      operation: "policy.write",
      resource: "workspace",
      action: "create",
      workspaceId: null,
      slug: fields.slug,
      displayName: fields.displayName,
      defaultIsolation: fields.defaultIsolation,
      iconKind: fields.iconKind,
      iconValue: fields.iconValue,
      dailySpendCap: fields.dailySpendCap,
    };
    const body = {
      slug: fields.slug,
      displayName: fields.displayName,
      defaultIsolation: fields.defaultIsolation,
      iconKind: fields.iconKind,
      iconValue: fields.iconValue,
      dailySpendCap: fields.dailySpendCap,
    };
    const reqBody = await withPasskeyStepUp(bindingFields, body, msgEl);
    return apiJson("/v2/workspaces", "POST", reqBody);
  };

  document.querySelectorAll("[data-ws-adopt-filter]").forEach((input) => {
    input.addEventListener("input", () => {
      const q = (input.value || "").trim().toLowerCase();
      const fold = input.closest(".ws-adopt-fold");
      if (!fold) return;
      fold.querySelectorAll("[data-ws-adopt-row]").forEach((row) => {
        const hay = row.getAttribute("data-search") || "";
        row.hidden = q.length > 0 && !hay.includes(q);
      });
    });
  });

  document.querySelectorAll("[data-ws-adopt-btn]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const slug = (btn.getAttribute("data-slug") || "").trim();
      const displayName = (btn.getAttribute("data-display-name") || slug).trim();
      if (!slug) return;
      const box = btn.closest("[data-ws-adopt-box]");
      const msg = (box && box.querySelector("[data-msg]")) || document.querySelector("[data-ws-adopt-msg]");
      btn.disabled = true;
      try {
        setMsg(msg, "Creating workspace " + slug + "...", "");
        const out = await createWorkspaceViaApi(
          {
            slug,
            displayName,
            defaultIsolation: "container",
            iconKind: null,
            iconValue: null,
            dailySpendCap: 10,
          },
          msg,
        );
        btn.disabled = false;
        if (!out.ok) {
          setMsg(msg, out.json.error || ("HTTP " + out.status), "err");
          return;
        }
        setMsg(msg, "Workspace " + slug + " created. Opening...", "ok");
        setTimeout(() => {
          window.location.assign("/v2/ui/w/" + encodeURIComponent(slug));
        }, 350);
      } catch (err) {
        btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  const wsCreateForm = document.getElementById("ws-create-form");
  if (wsCreateForm) {
    wsCreateForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const msg = wsCreateForm.querySelector("[data-msg]");
      const btn = wsCreateForm.querySelector("button[type=submit]");
      const slugEl = wsCreateForm.querySelector("input[name=slug]");
      const nameEl = wsCreateForm.querySelector("input[name=displayName]");
      const isoEl = wsCreateForm.querySelector("select[name=defaultIsolation]");
      const iconEl = wsCreateForm.querySelector("input[name=iconValue]");
      const capEl = wsCreateForm.querySelector("input[name=dailySpendCap]");
      const slug = slugEl ? slugEl.value.trim() : "";
      const displayName = nameEl ? nameEl.value.trim() : "";
      const defaultIsolation = isoEl && isoEl.value === "microvm" ? "microvm" : "container";
      const rawIcon = iconEl ? iconEl.value.trim() : "";
      const iconKind = rawIcon.length > 0 ? "emoji" : null;
      const iconValue = rawIcon.length > 0 ? rawIcon : null;
      const rawCap = capEl ? capEl.value.trim() : "";
      let dailySpendCap = 10;
      if (rawCap.length > 0) {
        const parsedCap = Number(rawCap);
        if (!Number.isFinite(parsedCap) || parsedCap < 0) {
          setMsg(msg, "Daily spend cap must be a non-negative number.", "err");
          return;
        }
        dailySpendCap = parsedCap;
      }
      if (!slug || !displayName) {
        setMsg(msg, "Slug and display name are required.", "err");
        return;
      }
      if (btn) btn.disabled = true;
      try {
        setMsg(msg, "Creating workspace " + slug + "...", "");
        const out = await createWorkspaceViaApi(
          { slug, displayName, defaultIsolation, iconKind, iconValue, dailySpendCap },
          msg,
        );
        if (btn) btn.disabled = false;
        if (!out.ok) {
          setMsg(msg, out.json.error || ("HTTP " + out.status), "err");
          return;
        }
        setMsg(msg, "Workspace " + slug + " created. Opening...", "ok");
        setTimeout(() => {
          window.location.assign("/v2/ui/w/" + encodeURIComponent(slug));
        }, 350);
      } catch (err) {
        if (btn) btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  }

  // Inline Djinn Chat Composer + Safe Markdown Renderer + Live Thread Polling
  function appendFormattedInline(parent, text) {
    const str = String(text || "");
    const pattern = /(\`[^\`]+\`|\\*\\*[^*]+\\*\\*|\\*[^*]+\\*)/g;
    let last = 0;
    let m = pattern.exec(str);
    while (m !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(str.slice(last, m.index)));
      const tok = m[0];
      if (tok.startsWith("\`") && tok.endsWith("\`")) {
        const code = document.createElement("code");
        code.textContent = tok.slice(1, -1);
        parent.appendChild(code);
      } else if (tok.startsWith("**") && tok.endsWith("**")) {
        const strong = document.createElement("strong");
        strong.textContent = tok.slice(2, -2);
        parent.appendChild(strong);
      } else if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
        const em = document.createElement("em");
        em.textContent = tok.slice(1, -1);
        parent.appendChild(em);
      } else {
        parent.appendChild(document.createTextNode(tok));
      }
      last = m.index + tok.length;
      m = pattern.exec(str);
    }
    if (last < str.length) parent.appendChild(document.createTextNode(str.slice(last)));
  }

  function buildSafeMarkdownDom(text) {
    const wrap = document.createElement("div");
    wrap.className = "md";
    const lines = String(text || "").replaceAll("\\r\\n", "\\n").split("\\n");
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trim() === "") { i += 1; continue; }
      if (line.trimStart().startsWith("\`\`\`")) {
        i += 1;
        const codeLines = [];
        while (i < lines.length && !lines[i].trimStart().startsWith("\`\`\`")) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        code.textContent = codeLines.join("\\n");
        pre.appendChild(code);
        wrap.appendChild(pre);
        continue;
      }
      const hMatch = /^(#{1,4})\\s+(.+)$/.exec(line.trim());
      if (hMatch) {
        const tag = "h" + Math.min(4, Math.max(2, hMatch[1].length + 1));
        const h = document.createElement(tag);
        appendFormattedInline(h, hMatch[2]);
        wrap.appendChild(h);
        i += 1;
        continue;
      }
      if (/^[-*]\\s+/.test(line.trim())) {
        const ul = document.createElement("ul");
        while (i < lines.length && /^[-*]\\s+/.test(lines[i].trim())) {
          const li = document.createElement("li");
          appendFormattedInline(li, lines[i].trim().replace(/^[-*]\\s+/, ""));
          ul.appendChild(li);
          i += 1;
        }
        wrap.appendChild(ul);
        continue;
      }
      if (/^\\d+\\.\\s+/.test(line.trim())) {
        const ol = document.createElement("ol");
        while (i < lines.length && /^\\d+\\.\\s+/.test(lines[i].trim())) {
          const li = document.createElement("li");
          appendFormattedInline(li, lines[i].trim().replace(/^\\d+\\.\\s+/, ""));
          ol.appendChild(li);
          i += 1;
        }
        wrap.appendChild(ol);
        continue;
      }
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !lines[i].trimStart().startsWith("\`\`\`") &&
        !/^(#{1,4})\\s+/.test(lines[i].trim()) &&
        !/^[-*]\\s+/.test(lines[i].trim()) &&
        !/^\\d+\\.\\s+/.test(lines[i].trim())
      ) {
        paraLines.push(lines[i]);
        i += 1;
      }
      const p = document.createElement("p");
      for (let j = 0; j < paraLines.length; j += 1) {
        if (j > 0) p.appendChild(document.createElement("br"));
        appendFormattedInline(p, paraLines[j]);
      }
      wrap.appendChild(p);
    }
    return wrap;
  }

  function renderWelcomeBlock(container) {
    const wsName = container.getAttribute("data-ws-name") || container.getAttribute("data-target") || "this workspace";
    const welcome = document.createElement("div");
    welcome.className = "dj-welcome";
    const head = document.createElement("div");
    head.className = "dj-welcome-head";
    const strong = document.createElement("strong");
    strong.textContent = "Wake your Master Djinn";
    head.appendChild(strong);
    welcome.appendChild(head);
    const p = document.createElement("p");
    p.className = "muted small mt-0";
    p.textContent = "No conversation in " + wsName + " yet. Send a message below or pick a starter prompt.";
    welcome.appendChild(p);
    const chipRow = document.createElement("div");
    chipRow.className = "chip-row";
    const starters = [
      "What milestones are open in this workspace?",
      "Which machine workers are online and ready for this repo?",
      "Check lit Candles and recent memory events.",
    ];
    for (const s of starters) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.setAttribute("data-chat-starter", s);
      btn.textContent = s;
      chipRow.appendChild(btn);
    }
    welcome.appendChild(chipRow);
    container.appendChild(welcome);
  }

  function renderThreadItems(container, items) {
    if (!container) return;
    container.textContent = "";
    if (!items || items.length === 0) {
      renderWelcomeBlock(container);
      return;
    }
    for (const item of items) {
      const isOp = item.role === "operator";
      const art = document.createElement("article");
      art.className = "dj-turn " + (isOp ? "dj-turn-operator" : "dj-turn-djinn");
      const head = document.createElement("div");
      head.className = "dj-turn-head";
      const roleEl = document.createElement("span");
      roleEl.className = "dj-turn-role";
      roleEl.textContent = isOp ? "You" : item.role === "system" ? "System" : "Master Djinn";
      const timeEl = document.createElement("span");
      timeEl.className = "dj-turn-time small muted";
      timeEl.textContent = item.createdAt ? new Date(item.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
      head.appendChild(roleEl);
      head.appendChild(timeEl);
      art.appendChild(head);

      const bodyDiv = document.createElement("div");
      bodyDiv.className = item.role === "djinn" ? "dj-turn-body dj-turn-body-md" : "dj-turn-body";
      if (item.role === "djinn") {
        bodyDiv.appendChild(buildSafeMarkdownDom(item.body || ""));
      } else {
        bodyDiv.textContent = item.body || "";
      }
      art.appendChild(bodyDiv);

      const metaParts = [];
      if (item.model) metaParts.push(item.model);
      if (Array.isArray(item.toolsUsed) && item.toolsUsed.length > 0) {
        metaParts.push(item.toolsUsed.length + (item.toolsUsed.length === 1 ? " tool" : " tools"));
      }
      if (typeof item.costUsd === "number" && item.costUsd > 0) metaParts.push("$" + item.costUsd.toFixed(4));
      if (item.branchRef) metaParts.push("branch: " + item.branchRef);
      if (!isOp && item.zone) metaParts.push(item.zone);
      if (metaParts.length > 0) {
        const metaDiv = document.createElement("div");
        metaDiv.className = "dj-turn-meta mono small muted";
        metaDiv.textContent = metaParts.join(" · ");
        art.appendChild(metaDiv);
      }
      container.appendChild(art);
    }
    container.scrollTop = container.scrollHeight;
  }

  // Auto-scroll server-rendered threads to the newest reply. An empty thread stays at its heading.
  document.querySelectorAll("[data-djinn-thread]").forEach((el) => {
    if (el.querySelector && !el.querySelector(".dj-turn")) return;
    el.scrollTop = el.scrollHeight;
  });

  // Optional branch toggle, textarea auto-grow, Enter-to-send, and starter prompt chips.
  document.querySelectorAll("[data-djinn-steer-form]").forEach((form) => {
    const bodyEl = form.querySelector("[name=body]");
    const branchRow = form.querySelector("[data-branch-row]");
    const branchInput = form.querySelector("[name=branchRef]");
    const toggleBtn = form.querySelector("[data-toggle-branch]");
    const clearBtn = form.querySelector("[data-clear-branch]");

    if (toggleBtn && branchRow) {
      toggleBtn.addEventListener("click", () => {
        const show = branchRow.hidden;
        branchRow.hidden = !show;
        toggleBtn.classList.toggle("active", show);
        if (show && branchInput) branchInput.focus();
      });
    }
    if (clearBtn && branchRow) {
      clearBtn.addEventListener("click", () => {
        if (branchInput) branchInput.value = "";
        branchRow.hidden = true;
        if (toggleBtn) toggleBtn.classList.remove("active");
      });
    }
    if (bodyEl && bodyEl.tagName === "TEXTAREA") {
      const resize = () => {
        bodyEl.style.height = "auto";
        bodyEl.style.height = Math.min(180, Math.max(54, bodyEl.scrollHeight)) + "px";
      };
      bodyEl.addEventListener("input", resize);
      bodyEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          form.requestSubmit();
        }
      });
    }
  });

  // Delegate clicks on starter prompt chips (works for both SSR and dynamically switched threads).
  document.addEventListener("click", (e) => {
    const chip = e.target && e.target.closest ? e.target.closest("[data-chat-starter]") : null;
    if (!chip) return;
    const text = chip.getAttribute("data-chat-starter") || "";
    const panel = chip.closest(".panel");
    const form = panel ? panel.querySelector("[data-djinn-steer-form]") : null;
    const bodyEl = form ? form.querySelector("[name=body]") : null;
    if (!form || !bodyEl || !text) return;
    bodyEl.value = text;
    form.requestSubmit();
  });

  const djTargetSelect = document.getElementById("dj-target");
  if (djTargetSelect) {
    djTargetSelect.addEventListener("change", async () => {
      const panel = djTargetSelect.closest(".panel");
      const threadEl = panel ? panel.querySelector("[data-djinn-thread]") : null;
      const slug = djTargetSelect.value;
      const optLabel = djTargetSelect.options[djTargetSelect.selectedIndex]?.textContent || slug;
      const panelCount = panel ? panel.querySelector(".panel-count") : null;
      if (panelCount) panelCount.textContent = optLabel.split(" (")[0] || slug;
      if (!threadEl || !slug) return;
      threadEl.setAttribute("data-target", slug);
      threadEl.setAttribute("data-ws-name", optLabel.split(" (")[0] || slug);
      const res = await fetch("/v2/djinns/" + encodeURIComponent(slug) + "/thread?limit=50").catch(() => null);
      if (!res || !res.ok) return;
      const data = await res.json().catch(() => null);
      if (data && Array.isArray(data.messages)) renderThreadItems(threadEl, data.messages);
    });
  }

  // The chat shows its own reply, so it needs no live notice until this time.
  let ownReplyUntil = 0;
  document.querySelectorAll("[data-djinn-steer-form]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const target = form.getAttribute("data-target") || (form.querySelector("[name=target]")?.value || "");
      const bodyEl = form.querySelector("[name=body]");
      const branchEl = form.querySelector("[name=branchRef]");
      const submitBtn = form.querySelector("button[type=submit]");
      const msg = form.querySelector("[data-msg]");
      const body = bodyEl ? bodyEl.value.trim() : "";
      if (!target || !body) { setMsg(msg, "Write a message first.", "err"); return; }

      const branchVal = branchEl && branchEl.value.trim() ? branchEl.value.trim() : null;
      if (submitBtn) submitBtn.disabled = true;

      const panel = form.closest(".panel");
      const threadEl = panel ? panel.querySelector("[data-djinn-thread]") : null;
      const beforeRes = await fetch("/v2/djinns/" + encodeURIComponent(target) + "/thread?limit=50").catch(() => null);
      const beforeJson = beforeRes && beforeRes.ok ? await beforeRes.json().catch(() => null) : null;
      const prevDjinnCount = beforeJson && Array.isArray(beforeJson.messages)
        ? beforeJson.messages.filter((m) => m.role === "djinn").length
        : 0;

      const out = await apiJson("/v2/djinns/" + encodeURIComponent(target) + "/messages", "POST", {
        body,
        branchRef: branchVal,
      });
      if (submitBtn) submitBtn.disabled = false;
      if (!out.ok) { setMsg(msg, out.json.error || ("HTTP " + out.status), "err"); return; }
      if (bodyEl) {
        bodyEl.value = "";
        if (bodyEl.tagName === "TEXTAREA") bodyEl.style.height = "54px";
      }
      setMsg(msg, "Thinking...", "ok");

      if (threadEl) {
        const optimistic = beforeJson && Array.isArray(beforeJson.messages) ? beforeJson.messages.slice() : [];
        optimistic.push({
          role: "operator",
          zone: "trusted",
          body,
          branchRef: branchVal,
          createdAt: new Date().toISOString(),
        });
        renderThreadItems(threadEl, optimistic);
        const thinking = document.createElement("div");
        thinking.className = "dj-turn dj-turn-djinn dj-thinking small";
        thinking.textContent = "Master Djinn is thinking...";
        threadEl.appendChild(thinking);
        threadEl.scrollTop = threadEl.scrollHeight;
      }

      const deadline = Date.now() + 45000;
      if (threadEl) ownReplyUntil = deadline;
      const poll = async () => {
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 800));
          const res = await fetch("/v2/djinns/" + encodeURIComponent(target) + "/thread?limit=50").catch(() => null);
          if (!res || !res.ok) continue;
          const data = await res.json().catch(() => null);
          if (!data || !Array.isArray(data.messages)) continue;
          const djinnCount = data.messages.filter((m) => m.role === "djinn").length;
          if (djinnCount > prevDjinnCount) {
            if (threadEl) renderThreadItems(threadEl, data.messages);
            ownReplyUntil = Date.now() + 2000;
            setMsg(msg, "", "");
            return;
          }
        }
        setMsg(msg, "Delivered. Reload for delayed replies.", "ok");
      };
      void poll();
    });
  });

  // Branch handoff spawn
  document.querySelectorAll("[data-handoff-form]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const ws = form.getAttribute("data-ws") || (form.querySelector("[name=workspace]")?.value || "");
      const title = (form.querySelector("[name=title]")?.value || "").trim();
      const branchRef = (form.querySelector("[name=branchRef]")?.value || "").trim();
      const note = (form.querySelector("[name=note]")?.value || "").trim();
      const msg = form.querySelector("[data-msg]");
      if (!ws || !title || !branchRef) { setMsg(msg, "Workspace, title, and darius/... branch are required.", "err"); return; }
      const out = await apiJson("/v2/djinns/" + encodeURIComponent(ws) + "/handoff", "POST", { title, branchRef, note });
      if (!out.ok) { setMsg(msg, out.json.error || ("HTTP " + out.status), "err"); return; }
      setMsg(msg, "Task Djinn spawned (" + (out.json.djinnId || "ok") + "). Reloading...", "ok");
      setTimeout(() => window.location.reload(), 600);
    });
  });

  // Write-only API Key Vault upload (never inside a GET form; clears secret immediately)
  const submitVaultKey = async (opts) => {
    const { provider, label, wsSelect, budgetRaw, secretEl, msg, submitBtn } = opts;
    const wsVal = (wsSelect?.value || "").trim();
    const wsId = wsVal === "__global__" || !wsVal ? null : (selectedWsId(wsSelect) || wsVal);
    const budget = budgetRaw ? Number(budgetRaw) : null;
    const secret = secretEl ? secretEl.value.trim() : "";
    if (!provider || !secret) { setMsg(msg, "Provider and secret token are required.", "err"); return; }
    if (!label) { setMsg(msg, "Credential label is required.", "err"); return; }
    if (submitBtn) submitBtn.disabled = true;
    try {
      const reqBody = await withPasskeyStepUp(
        {
          operation: "policy.write",
          resource: "workspace_key",
          workspaceId: wsId,
          provider,
          label,
          monthlyBudgetUsd: budget,
        },
        {
          provider,
          label,
          workspaceId: wsId,
          secret,
          monthlyBudgetUsd: budget,
        },
        msg,
      );
      const out = await apiJson("/v2/keys", "POST", reqBody);
      if (secretEl) secretEl.value = "";
      if (submitBtn) submitBtn.disabled = false;
      if (!out.ok) { setMsg(msg, out.json.error || ("HTTP " + out.status), "err"); return; }
      setMsg(msg, "Encrypted credential saved (" + provider + "/" + label + "). Reloading...", "ok");
      setTimeout(() => window.location.reload(), 500);
    } catch (err) {
      if (secretEl) secretEl.value = "";
      if (submitBtn) submitBtn.disabled = false;
      setMsg(msg, err instanceof Error ? err.message : String(err), "err");
    }
  };

  const keyBtn = document.getElementById("save-key-btn");
  if (keyBtn) {
    keyBtn.addEventListener("click", async () => {
      const provider = (document.getElementById("key-provider")?.value || "").trim().toLowerCase();
      const label = (document.getElementById("key-label")?.value || "").trim() || ("default-" + provider);
      await submitVaultKey({
        provider,
        label,
        wsSelect: document.getElementById("key-ws"),
        budgetRaw: (document.getElementById("key-budget")?.value || "").trim(),
        secretEl: document.getElementById("key-secret"),
        msg: document.getElementById("key-msg"),
        submitBtn: keyBtn,
      });
    });
  }

  document.querySelectorAll("[data-approve-key-form]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const provider = (form.querySelector("[name=provider]")?.value || "external-http").trim().toLowerCase();
      const label = (form.querySelector("[name=label]")?.value || "").trim();
      await submitVaultKey({
        provider,
        label,
        wsSelect: form.querySelector("[name=scope]"),
        budgetRaw: (form.querySelector("[name=monthlyBudgetUsd]")?.value || "").trim(),
        secretEl: form.querySelector("[name=secret]"),
        msg: form.querySelector("[data-msg]"),
        submitBtn: form.querySelector("button[type=submit]"),
      });
    });
  });

  // Model override approve / remove / resolve / live catalog
  const submitModelOverride = async (fromModel, toModel, scopeSelect, msg, submitBtn) => {
    const scopeVal = (scopeSelect?.value || "__global__").trim();
    if (!fromModel || !toModel) { setMsg(msg, "From model and target model are required.", "err"); return; }
    const isGlobal = scopeVal === "__global__";
    const ws = isGlobal ? "_global" : scopeVal;
    const targetWs = isGlobal ? null : (selectedWsId(scopeSelect) || scopeVal);
    if (submitBtn) submitBtn.disabled = true;
    try {
      const reqBody = await withPasskeyStepUp(
        { operation: "policy.write", workspaceId: targetWs, fromModel, toModel },
        { fromModel, toModel, scope: isGlobal ? "global" : "workspace" },
        msg,
      );
      const out = await apiJson("/v2/workspaces/" + encodeURIComponent(ws) + "/model-overrides", "POST", reqBody);
      if (submitBtn) submitBtn.disabled = false;
      if (!out.ok) { setMsg(msg, out.json.error || ("HTTP " + out.status), "err"); return; }
      setMsg(msg, "Trusted override saved: " + fromModel + " -> " + toModel + ". Reloading...", "ok");
      setTimeout(() => window.location.reload(), 500);
    } catch (err) {
      if (submitBtn) submitBtn.disabled = false;
      setMsg(msg, err instanceof Error ? err.message : String(err), "err");
    }
  };

  const overrideForm = document.getElementById("override-form");
  if (overrideForm) {
    overrideForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fromModel = (document.getElementById("ov-from")?.value || "").trim();
      const toModel = (document.getElementById("ov-to")?.value || "").trim();
      const scopeSelect = document.getElementById("ov-scope");
      const msg = document.getElementById("ov-msg");
      const btn = overrideForm.querySelector("button[type=submit]");
      await submitModelOverride(fromModel, toModel, scopeSelect, msg, btn);
    });
  }

  // Dedicated /v2/ui/approve pre-filled confirmation forms
  document.querySelectorAll("[data-approve-override-form]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fromModel = (form.querySelector("[name=fromModel]")?.value || "").trim();
      const toModel = (form.querySelector("[name=toModel]")?.value || "").trim();
      const scopeSelect = form.querySelector("[name=scope]");
      const msg = form.querySelector("[data-msg]");
      const btn = form.querySelector("button[type=submit]");
      await submitModelOverride(fromModel, toModel, scopeSelect, msg, btn);
    });
  });

  document.querySelectorAll("[data-approve-delete-override-form]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fromModel = (form.getAttribute("data-from") || "").trim().toLowerCase();
      const ws = form.getAttribute("data-ws") || "_global";
      const isGlobal = form.getAttribute("data-scope") === "global";
      const wsIdAttr = (form.getAttribute("data-ws-id") || "").trim();
      const targetWs = isGlobal ? null : (wsIdAttr || ws);
      const msg = form.querySelector("[data-msg]");
      const btn = form.querySelector("button[type=submit]");
      if (!fromModel) { setMsg(msg, "From model is required.", "err"); return; }
      if (btn) btn.disabled = true;
      try {
        const reqBody = await withPasskeyStepUp(
          { operation: "policy.write", action: "delete_model_override", workspaceId: targetWs, fromModel },
          {},
          msg,
        );
        const qs = isGlobal ? "?scope=global" : "";
        const out = await apiJson("/v2/workspaces/" + encodeURIComponent(ws) + "/model-overrides/" + encodeURIComponent(fromModel) + qs, "DELETE", reqBody);
        if (btn) btn.disabled = false;
        if (!out.ok) { setMsg(msg, out.json.error || ("HTTP " + out.status), "err"); return; }
        setMsg(msg, "Model override removed (" + fromModel + "). Reloading...", "ok");
        setTimeout(() => window.location.reload(), 500);
      } catch (err) {
        if (btn) btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  document.querySelectorAll("[data-approve-adopt-form]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = form.querySelector("[data-msg]");
      const btn = form.querySelector("button[type=submit]");
      const slug = (form.querySelector("[name=slug]")?.value || "").trim();
      const displayName = (form.querySelector("[name=displayName]")?.value || slug).trim();
      const isoVal = form.querySelector("[name=defaultIsolation]")?.value || "container";
      const defaultIsolation = isoVal === "microvm" ? "microvm" : "container";
      const rawIcon = (form.querySelector("[name=iconValue]")?.value || "").trim();
      const iconKind = rawIcon.length > 0 ? "emoji" : null;
      const iconValue = rawIcon.length > 0 ? rawIcon : null;
      const rawCap = (form.querySelector("[name=dailySpendCap]")?.value || "").trim();
      let dailySpendCap = 10;
      if (rawCap.length > 0) {
        const parsedCap = Number(rawCap);
        if (!Number.isFinite(parsedCap) || parsedCap < 0) {
          setMsg(msg, "Daily spend cap must be a non-negative number.", "err");
          return;
        }
        dailySpendCap = parsedCap;
      }
      if (!slug || !displayName) {
        setMsg(msg, "Slug and display name are required.", "err");
        return;
      }
      if (btn) btn.disabled = true;
      try {
        setMsg(msg, "Adopting workspace " + slug + "...", "");
        const out = await createWorkspaceViaApi(
          { slug, displayName, defaultIsolation, iconKind, iconValue, dailySpendCap },
          msg,
        );
        if (btn) btn.disabled = false;
        if (!out.ok) { setMsg(msg, out.json.error || ("HTTP " + out.status), "err"); return; }
        setMsg(msg, "Workspace " + slug + " adopted. Opening...", "ok");
        setTimeout(() => { window.location.assign("/v2/ui/w/" + encodeURIComponent(slug)); }, 350);
      } catch (err) {
        if (btn) btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  document.querySelectorAll("[data-approve-candle-form]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const ws = form.getAttribute("data-ws") || "";
      const key = form.getAttribute("data-key") || "";
      const decision = (form.querySelector("[name=decision]")?.value || "accept").trim();
      const note = (form.querySelector("[name=note]")?.value || "").trim();
      const msg = form.querySelector("[data-msg]");
      const btn = form.querySelector("button[type=submit]");
      if (decision === "answer" && !note) {
        setMsg(msg, "Enter a ruling note before confirming Answer.", "err");
        return;
      }
      const op = decision === "answer" ? "candle.answer" : decision === "accept" ? "candle.accept" : "candle.out";
      if (btn) btn.disabled = true;
      try {
        const baseBody = { workspaceId: ws, key, action: decision, note: note || null };
        const reqBody = await withPasskeyStepUp(
          { operation: op, workspaceId: ws, key, action: decision, note: note || null },
          baseBody,
          msg,
        );
        const out = await apiJson("/v2/candles/action", "POST", reqBody);
        if (btn) btn.disabled = false;
        if (!out.ok) { setMsg(msg, out.json.error || ("HTTP " + out.status), "err"); return; }
        setMsg(msg, "Candle updated (" + decision + "). Reloading...", "ok");
        setTimeout(() => window.location.reload(), 450);
      } catch (err) {
        if (btn) btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  document.querySelectorAll("[data-delete-override]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const fromModel = (btn.getAttribute("data-from") || "").trim().toLowerCase();
      const ws = btn.getAttribute("data-ws") || "_global";
      const isGlobal = btn.getAttribute("data-scope") === "global";
      const wsIdAttr = (btn.getAttribute("data-ws-id") || "").trim();
      const targetWs = isGlobal ? null : (wsIdAttr || ws);
      const msg = document.getElementById("ov-msg");
      btn.disabled = true;
      try {
        const reqBody = await withPasskeyStepUp(
          { operation: "policy.write", action: "delete_model_override", workspaceId: targetWs, fromModel },
          {},
          msg,
        );
        const qs = isGlobal ? "?scope=global" : "";
        const out = await apiJson("/v2/workspaces/" + encodeURIComponent(ws) + "/model-overrides/" + encodeURIComponent(fromModel) + qs, "DELETE", reqBody);
        if (out.ok) window.location.reload();
        else {
          btn.disabled = false;
          setMsg(msg, out.json.error || ("HTTP " + out.status), "err");
        }
      } catch (err) {
        btn.disabled = false;
        setMsg(msg, err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  const resolveForm = document.getElementById("resolve-form");
  if (resolveForm) {
    resolveForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const requested = (document.getElementById("res-requested")?.value || "").trim();
      const ws = (document.getElementById("res-ws")?.value || "_global").trim();
      const msg = document.getElementById("res-msg");
      if (!requested) return;
      const out = await apiJson("/v2/workspaces/" + encodeURIComponent(ws) + "/model-resolve", "POST", { requested, lightCandle: false });
      if (out.ok && out.json.selection) {
        const s = out.json.selection;
        setMsg(msg, "Resolved: " + s.provider + "/" + s.model + " (tier: " + s.tier + ", source: " + s.source + ")", "ok");
      } else if (out.json.failure) {
        const f = out.json.failure;
        setMsg(msg, "Blocked (" + f.reason + "): needs '" + f.missingProvider + "'. Available: " + ((f.availableProviders || []).join(", ") || "none"), "err");
      } else {
        setMsg(msg, out.json.error || ("HTTP " + out.status), "err");
      }
    });
  }

  const catalogBox = document.getElementById("live-models-box");
  const loadLiveModels = async (refresh) => {
    if (!catalogBox) return;
    catalogBox.innerHTML = '<div class="muted small">Querying configured provider APIs...</div>';
    const out = await apiJson("/v2/models" + (refresh ? "?refresh=1" : ""), "GET");
    if (!out.ok) {
      catalogBox.innerHTML = '<div class="status-msg err">' + esc(out.json.error || ("HTTP " + out.status)) + '</div>';
      return;
    }
    const provs = out.json.providers || [];
    if (provs.length === 0) {
      catalogBox.innerHTML = '<div class="empty">No API keys in the vault yet. Store a Gemini, Anthropic, OpenAI, or OpenRouter key above to browse live models.</div>';
      return;
    }
    let html = "";
    for (const p of provs) {
      if (p.status !== "ok") {
        html += '<div class="status-msg err">' + esc(p.provider) + ': ' + esc(p.error || "failed") + '</div>';
        continue;
      }
      html += '<div class="panel-head mt-10"><span class="panel-title">' + esc(p.provider) + '</span><span class="panel-count">' + esc(p.models.length) + ' models</span></div>';
      html += '<div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Model ID</th><th>Tier</th><th>Context</th><th>Quick Map (Global)</th></tr></thead><tbody>';
      for (const m of p.models.slice(0, 24)) {
        const ctx = m.inputTokenLimit ? (m.inputTokenLimit >= 1000000 ? (m.inputTokenLimit / 1000000).toFixed(1) + "M" : Math.round(m.inputTokenLimit / 1000) + "k") : "-";
        html += '<tr>'
          + '<td class="cell-primary"><div class="mono">' + esc(m.id) + '</div><div class="muted small">' + esc(m.displayName) + '</div></td>'
          + '<td data-label="Tier" class="mono small">' + esc(m.tier) + '</td>'
          + '<td data-label="Context" class="mono small">' + esc(ctx) + '</td>'
          + '<td class="cell-actions"><div class="btn-group"><button type="button" class="act-btn-quiet" data-quick-map="balanced" data-model="' + esc(m.id) + '">Default</button>'
          + '<button type="button" class="act-btn-quiet" data-quick-map="fast" data-model="' + esc(m.id) + '">Fast</button>'
          + '<button type="button" class="act-btn-quiet" data-quick-map="sonnet" data-model="' + esc(m.id) + '">Remap sonnet</button></div></td>'
          + '</tr>';
      }
      html += '</tbody></table></div>';
    }
    catalogBox.innerHTML = html;
    catalogBox.querySelectorAll("[data-quick-map]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const fromModel = btn.getAttribute("data-quick-map") || "balanced";
        const toModel = btn.getAttribute("data-model") || "";
        const msg = document.getElementById("ov-msg");
        btn.disabled = true;
        try {
          const reqBody = await withPasskeyStepUp(
            { operation: "policy.write", workspaceId: null, fromModel, toModel },
            { fromModel, toModel, scope: "global" },
            msg,
          );
          const res = await apiJson("/v2/workspaces/_global/model-overrides", "POST", reqBody);
          if (res.ok) window.location.reload();
          else {
            btn.disabled = false;
            setMsg(msg, res.json.error || ("HTTP " + res.status), "err");
          }
        } catch (err) {
          btn.disabled = false;
          setMsg(msg, err instanceof Error ? err.message : String(err), "err");
        }
      });
    });
  };
  if (catalogBox) {
    void loadLiveModels(false);
    const refreshBtn = document.getElementById("refresh-models-btn");
    if (refreshBtn) refreshBtn.addEventListener("click", () => void loadLiveModels(true));
  }

  // DuckDB Memory SQL Runner
  const memForm = document.getElementById("memory-form");
  if (memForm) {
    const sqlEl = document.getElementById("memory-sql");
    const wsEl = document.getElementById("memory-ws");
    const outEl = document.getElementById("memory-results");
    const provEl = document.getElementById("memory-prov");
    const msgEl = document.getElementById("memory-msg");

    document.querySelectorAll("[data-sql-preset]").forEach((chip) => {
      chip.addEventListener("click", () => {
        if (sqlEl) sqlEl.value = chip.getAttribute("data-sql-preset") || "";
        memForm.requestSubmit();
      });
    });

    memForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const workspaceId = wsEl ? wsEl.value : "";
      const sql = sqlEl ? sqlEl.value.trim() : "";
      if (!workspaceId || !sql) { setMsg(msgEl, "Select a workspace and enter a SELECT query.", "err"); return; }
      setMsg(msgEl, "Running read-only query...", "");
      const out = await apiJson("/v2/memory/query", "POST", { workspaceId, sql, maxRows: 50 });
      if (!out.ok) { setMsg(msgEl, out.json.error || ("HTTP " + out.status), "err"); return; }
      const rows = out.json.rows || [];
      const ts = out.json.trustSummary || { trustedCount: 0, untrustedCount: 0 };
      if (provEl) {
        provEl.innerHTML = '<span>Trusted rows: <strong>' + esc(ts.trustedCount) + '</strong></span>'
          + '<span>Untrusted rows: <strong>' + esc(ts.untrustedCount) + '</strong></span>'
          + (out.json.quoteNotice ? '<span class="muted">' + esc(out.json.quoteNotice) + '</span>' : '');
      }
      setMsg(msgEl, "Returned " + rows.length + " row(s)" + (out.json.truncated ? " (truncated)" : "") + ".", "ok");
      if (!outEl) return;
      if (rows.length === 0) {
        outEl.innerHTML = '<div class="empty">Query returned 0 rows.</div>';
        return;
      }
      const cols = Object.keys(rows[0] || {});
      let tbl = '<div class="tbl-wrap"><table class="tbl"><thead><tr>' + cols.map((c) => '<th>' + esc(c) + '</th>').join("") + '</tr></thead><tbody>';
      for (const r of rows) {
        tbl += '<tr>' + cols.map((c) => '<td class="mono small">' + esc(typeof r[c] === "object" && r[c] !== null ? JSON.stringify(r[c]) : (r[c] ?? "")) + '</td>').join("") + '</tr>';
      }
      tbl += '</tbody></table></div>';
      outEl.innerHTML = tbl;
    });
  }

  // Milestone inline filter on Workspace -> Milestones tab
  const msFilter = document.getElementById("ws-ms-filter");
  if (msFilter) {
    msFilter.addEventListener("input", () => {
      const q = msFilter.value.trim().toLowerCase();
      document.querySelectorAll("[data-ms-row]").forEach((row) => {
        const hay = (row.getAttribute("data-ms-hay") || "").toLowerCase();
        row.hidden = q.length > 0 && !hay.includes(q);
      });
    });
  }

  // Live SSE stream from /v2/mcp/events/stream
  const sseDot = document.getElementById("sse-dot");
  const sseLabel = document.getElementById("sse-label");
  const liveBar = document.getElementById("live-bar");
  const liveBarText = document.getElementById("live-bar-text");
  if (typeof EventSource !== "undefined") {
    try {
      const notify = (label) => () => {
        if (liveBarText) liveBarText.textContent = label + " arrived on the Control Plane.";
        if (liveBar) liveBar.classList.add("show");
        if (!sseDot) return;
        sseDot.classList.remove("beat");
        void sseDot.offsetWidth;
        sseDot.classList.add("beat");
      };
      const openStream = () => {
        const source = new EventSource("/v2/mcp/events/stream");
        source.onopen = () => {
          if (sseDot) sseDot.classList.remove("off");
          if (sseLabel) sseLabel.textContent = "Live stream";
        };
        source.onerror = () => {
          if (sseDot) sseDot.classList.add("off");
          if (sseLabel) sseLabel.textContent = "Reconnecting...";
        };
        source.addEventListener("candle.lit", notify("A new lit Candle"));
        source.addEventListener("candle.updated", notify("A Candle update"));
        source.addEventListener("approval.requested", notify("A new approval request"));
        const notifyReply = notify("A Djinn completion");
        source.addEventListener("djinn.completed", () => { if (Date.now() > ownReplyUntil) notifyReply(); });
        return source;
      };
      let stream = openStream();
      // A browser allows six connections per host. Free this one before the next page loads.
      if (typeof window.addEventListener === "function") {
        window.addEventListener("pagehide", () => stream.close());
        window.addEventListener("pageshow", (e) => { if (e.persisted) stream = openStream(); });
      }
    } catch {}
  }
})();
`;
