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
  document.querySelectorAll("[data-cycle-theme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const root = document.documentElement;
      const cur = root.getAttribute("data-theme") || "dark";
      const next = cur === "dark" ? "light" : cur === "light" ? "system" : "dark";
      root.setAttribute("data-theme", next);
      setCookie("darius_theme", next);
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
  const closeRail = () => {
    if (rail) rail.classList.remove("open");
    if (scrim) scrim.classList.remove("open");
  };
  document.querySelectorAll("[data-toggle-rail]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!rail || !scrim) return;
      const open = rail.classList.toggle("open");
      scrim.classList.toggle("open", open);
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
    el.textContent = text;
    el.className = "status-msg" + (kind ? " " + kind : "");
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
      btn.disabled = true;
      const out = await apiJson("/v2/candles/action", "POST", { workspaceId: ws, key, action, note: note || null });
      btn.disabled = false;
      if (!out.ok) {
        setMsg(msg, out.json.error || ("HTTP " + out.status), "err");
        return;
      }
      setMsg(msg, "Candle updated (" + action + "). Reloading...", "ok");
      setTimeout(() => window.location.reload(), 450);
    });
  });

  // Inline Approval actions
  document.querySelectorAll("[data-approval-decision]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const box = btn.closest("[data-approval-box]");
      if (!box) return;
      const id = box.getAttribute("data-id") || "";
      const decision = btn.getAttribute("data-approval-decision") || "denied";
      const noteEl = box.querySelector("input[name=note]");
      const note = noteEl ? noteEl.value.trim() : "";
      const msg = box.querySelector("[data-msg]");
      btn.disabled = true;
      const out = await apiJson("/v2/approvals/" + encodeURIComponent(id) + "/resolve", "POST", { decision, note: note || null });
      btn.disabled = false;
      if (!out.ok) {
        setMsg(msg, out.json.error || ("HTTP " + out.status), "err");
        return;
      }
      setMsg(msg, "Approval " + decision + ". Reloading...", "ok");
      setTimeout(() => window.location.reload(), 450);
    });
  });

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

  // Auto-scroll server-rendered threads to the newest reply.
  document.querySelectorAll("[data-djinn-thread]").forEach((el) => {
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
  const keyBtn = document.getElementById("save-key-btn");
  if (keyBtn) {
    keyBtn.addEventListener("click", async () => {
      const provider = (document.getElementById("key-provider")?.value || "").trim();
      const label = (document.getElementById("key-label")?.value || "").trim() || ("default-" + provider);
      const wsVal = (document.getElementById("key-ws")?.value || "").trim();
      const budgetRaw = (document.getElementById("key-budget")?.value || "").trim();
      const secretEl = document.getElementById("key-secret");
      const secret = secretEl ? secretEl.value.trim() : "";
      const msg = document.getElementById("key-msg");
      if (!provider || !secret) { setMsg(msg, "Provider and API key are required.", "err"); return; }
      keyBtn.disabled = true;
      const out = await apiJson("/v2/keys", "POST", {
        provider,
        label,
        workspaceId: wsVal === "__global__" || !wsVal ? null : wsVal,
        secret,
        monthlyBudgetUsd: budgetRaw ? Number(budgetRaw) : null,
      });
      if (secretEl) secretEl.value = "";
      keyBtn.disabled = false;
      if (!out.ok) { setMsg(msg, out.json.error || ("HTTP " + out.status), "err"); return; }
      setMsg(msg, "Encrypted key saved (" + provider + "/" + label + "). Reloading...", "ok");
      setTimeout(() => window.location.reload(), 600);
    });
  }

  // Model override approve / remove / resolve / live catalog
  const overrideForm = document.getElementById("override-form");
  if (overrideForm) {
    overrideForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fromModel = (document.getElementById("ov-from")?.value || "").trim();
      const toModel = (document.getElementById("ov-to")?.value || "").trim();
      const scopeVal = (document.getElementById("ov-scope")?.value || "__global__").trim();
      const msg = document.getElementById("ov-msg");
      if (!fromModel || !toModel) { setMsg(msg, "From model and target model are required.", "err"); return; }
      const isGlobal = scopeVal === "__global__";
      const ws = isGlobal ? "_global" : scopeVal;
      const out = await apiJson("/v2/workspaces/" + encodeURIComponent(ws) + "/model-overrides", "POST", {
        fromModel,
        toModel,
        scope: isGlobal ? "global" : "workspace",
      });
      if (!out.ok) { setMsg(msg, out.json.error || ("HTTP " + out.status), "err"); return; }
      setMsg(msg, "Trusted override saved: " + fromModel + " -> " + toModel + ". Reloading...", "ok");
      setTimeout(() => window.location.reload(), 500);
    });
  }

  document.querySelectorAll("[data-delete-override]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const fromModel = btn.getAttribute("data-from") || "";
      const ws = btn.getAttribute("data-ws") || "_global";
      const isGlobal = btn.getAttribute("data-scope") === "global";
      btn.disabled = true;
      const qs = isGlobal ? "?scope=global" : "";
      const out = await apiJson("/v2/workspaces/" + encodeURIComponent(ws) + "/model-overrides/" + encodeURIComponent(fromModel) + qs, "DELETE");
      if (out.ok) window.location.reload();
      else btn.disabled = false;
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
      catalogBox.innerHTML = '<div class="empty">No API keys vaulted yet. Store a Gemini, Anthropic, OpenAI, or OpenRouter key above to browse live models.</div>';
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
        btn.disabled = true;
        const res = await apiJson("/v2/workspaces/_global/model-overrides", "POST", { fromModel, toModel, scope: "global" });
        if (res.ok) window.location.reload();
        else btn.disabled = false;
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
      const es = new EventSource("/v2/mcp/events/stream");
      es.onopen = () => {
        if (sseDot) sseDot.classList.remove("off");
        if (sseLabel) sseLabel.textContent = "Live stream";
      };
      es.onerror = () => {
        if (sseDot) sseDot.classList.add("off");
        if (sseLabel) sseLabel.textContent = "Reconnecting...";
      };
      const notify = (label) => () => {
        if (liveBarText) liveBarText.textContent = label + " arrived on the Control Plane.";
        if (liveBar) liveBar.classList.add("show");
      };
      es.addEventListener("candle.lit", notify("A new lit Candle"));
      es.addEventListener("candle.updated", notify("A Candle update"));
      es.addEventListener("approval.requested", notify("A new approval request"));
      es.addEventListener("djinn.completed", notify("A Djinn completion"));
    } catch {}
  }
})();
`;
