(() => {
  const TOKEN_KEY = 'wa_gw_admin_token';

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    admin: null,
    meta: {
      appName: 'WhatsApp API Gateway',
      appDomain: window.location.host,
      appPublicUrl: window.location.origin,
      metaWebhookUrl: `${window.location.origin}/webhook/meta`,
      metaVerifyToken: null,
      availableEvents: [],
      availableScopes: [],
    },
    currentTab: 'overview',
    apps: [],
    instances: [],
    instanceFilterApp: '',
    instanceSearch: '',
    logsSubTab: 'webhooks',
    qrPollTimer: null,
  };

  const TAB_TITLES = {
    overview: 'Visão Geral',
    instances: 'Instâncias WhatsApp',
    apps: 'Aplicações Integradas & API Keys',
    logs: 'Logs de Webhooks & Mensagens',
    docs: 'Documentação da API (v1)',
    settings: 'Configurações da Conta',
  };

  // ---------- Utils ----------
  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDate(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('pt-BR');
    } catch {
      return String(iso);
    }
  }

  function integrationBadge(integration) {
    if (integration === 'WHATSAPP-BUSINESS') {
      return '<span class="badge badge-info" style="margin-top:4px;">Meta Oficial</span>';
    }
    return '<span class="badge badge-neutral" style="margin-top:4px;">Baileys</span>';
  }

  function statusBadge(status) {
    const s = String(status || 'close').toLowerCase();
    if (s === 'open' || s === 'connected') {
      return '<span class="badge badge-success"><span class="badge-dot"></span>Conectado</span>';
    }
    if (s === 'connecting') {
      return '<span class="badge badge-warning"><span class="badge-dot"></span>Conectando</span>';
    }
    return '<span class="badge badge-danger"><span class="badge-dot"></span>Desconectado</span>';
  }

  function toast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  async function copyText(text, label = 'Copiado!') {
    try {
      await navigator.clipboard.writeText(text);
      toast(label, 'success');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      toast(label, 'success');
    }
  }

  async function api(path, options = {}) {
    const headers = {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
    };
    const res = await fetch(`/api/admin${path}`, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    if (res.status === 401 && path !== '/auth/login') {
      logout();
      throw new Error('Sessão expirada. Faça login novamente.');
    }
    if (!res.ok) {
      const msg = data?.error?.message || `Erro HTTP ${res.status}`;
      const details = Array.isArray(data?.error?.details)
        ? ' — ' + data.error.details.map((d) => `${d.field}: ${d.message}`).join('; ')
        : '';
      throw new Error(msg + details);
    }
    return data;
  }

  // ---------- Modal ----------
  function stopQrPolling() {
    if (state.qrPollTimer) {
      clearInterval(state.qrPollTimer);
      state.qrPollTimer = null;
    }
  }

  function openModal(title, html, { wide = false } = {}) {
    stopQrPolling();
    const dialog = document.getElementById('modal-dialog');
    dialog.classList.toggle('wide', wide);
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = html;
    document.getElementById('modal-backdrop').classList.remove('hidden');
  }

  function closeModal() {
    stopQrPolling();
    document.getElementById('modal-backdrop').classList.add('hidden');
    document.getElementById('modal-body').innerHTML = '';
  }

  // ---------- Auth ----------
  function showLogin() {
    document.getElementById('login-view').classList.remove('hidden');
    document.getElementById('app-view').classList.add('hidden');
  }

  function showApp() {
    document.getElementById('login-view').classList.add('hidden');
    document.getElementById('app-view').classList.remove('hidden');
    document.getElementById('sidebar-app-name').textContent = state.meta.appName;
    document.getElementById('sidebar-domain').textContent = state.meta.appDomain;
    document.getElementById('admin-name').textContent = state.admin?.name || 'Admin';
    document.getElementById('admin-email').textContent = state.admin?.email || '';
    document.getElementById('admin-avatar').textContent = (state.admin?.name || 'A')[0].toUpperCase();
  }

  function logout() {
    stopQrPolling();
    state.token = '';
    state.admin = null;
    localStorage.removeItem(TOKEN_KEY);
    showLogin();
  }

  async function initSession() {
    if (!state.token) {
      showLogin();
      return;
    }
    try {
      const me = await api('/auth/me');
      state.admin = me.admin;
      state.meta = { ...state.meta, ...me.meta };
      showApp();
      await loadTab(state.currentTab);
    } catch {
      logout();
    }
  }

  // ---------- Navigation ----------
  async function loadTab(tab) {
    stopQrPolling();
    state.currentTab = tab;
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('page-title').textContent = TAB_TITLES[tab] || 'Painel';
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });

    const content = document.getElementById('content');
    content.innerHTML = '<div class="empty-state">Carregando...</div>';

    try {
      if (tab === 'overview') await renderOverview(content);
      else if (tab === 'instances') await renderInstances(content);
      else if (tab === 'apps') await renderApps(content);
      else if (tab === 'logs') await renderLogs(content);
      else if (tab === 'docs') renderDocs(content);
      else if (tab === 'settings') renderSettings(content);
    } catch (err) {
      content.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  function updateHealthPills(health) {
    const el = document.getElementById('health-pills');
    if (!health) {
      el.innerHTML = '';
      return;
    }
    const dbLabel = health.databaseDialect === 'mysql' ? 'MySQL' : 'PostgreSQL';
    const dbBadge = health.database
      ? `<span class="badge badge-success"><span class="badge-dot"></span>${dbLabel} OK</span>`
      : `<span class="badge badge-danger"><span class="badge-dot"></span>${dbLabel} Offline</span>`;
    const evoBadge = health.evolution
      ? `<span class="badge badge-success"><span class="badge-dot"></span>Evolution${health.evolutionVersion ? ' v' + esc(health.evolutionVersion) : ' OK'}</span>`
      : '<span class="badge badge-danger"><span class="badge-dot"></span>Evolution Offline</span>';
    el.innerHTML = dbBadge + evoBadge;
  }

  // ---------- Tab: Overview ----------
  async function renderOverview(container) {
    const data = await api('/overview');
    updateHealthPills(data.health);
    const s = data.stats;

    container.innerHTML = `
      <div class="kpi-grid">
        <div class="card">
          <div class="kpi-label">Instâncias Conectadas</div>
          <div class="kpi-value" style="color: var(--primary);">${s.instancesConnected} / ${s.instancesTotal}</div>
          <div class="kpi-sub">${s.instancesConnecting} conectando · ${s.instancesOffline} offline</div>
        </div>
        <div class="card">
          <div class="kpi-label">Aplicações Integradas</div>
          <div class="kpi-value">${s.appsActive}</div>
          <div class="kpi-sub">${s.appsTotal} cadastrada(s) no total</div>
        </div>
        <div class="card">
          <div class="kpi-label">Mensagens Hoje</div>
          <div class="kpi-value">${s.messagesToday}</div>
          <div class="kpi-sub">${s.messagesFailedToday} falha(s) registrada(s)</div>
        </div>
        <div class="card">
          <div class="kpi-label">Webhooks Entregues Hoje</div>
          <div class="kpi-value">${s.webhooksSuccessRate}%</div>
          <div class="kpi-sub">${s.webhooksToday} disparo(s) hoje</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">Ações Rápidas</div>
          <div class="toolbar-group">
            <button class="btn btn-primary btn-sm" id="ov-new-instance">+ Nova Instância</button>
            <button class="btn btn-secondary btn-sm" id="ov-new-app">+ Nova Aplicação</button>
            <button class="btn btn-ghost btn-sm" id="ov-docs">Ver Docs API</button>
          </div>
        </div>
        <p class="subtitle">
          Endpoint base de integração: <span class="mono" style="color:var(--primary)">${esc(state.meta.appPublicUrl)}/api/v1</span>
          &nbsp;·&nbsp;
          <a href="/api/v1/openapi.json" target="_blank" style="color:var(--info);text-decoration:none;">OpenAPI JSON</a>
        </p>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">Instâncias Recentes</div>
          <button class="btn btn-ghost btn-sm" id="ov-all-instances">Ver todas</button>
        </div>
        ${
          data.recentInstances.length === 0
            ? '<div class="empty-state">Nenhuma instância cadastrada ainda. Crie sua primeira instância ou integre uma aplicação via API.</div>'
            : `
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Instância</th>
                  <th>Aplicação</th>
                  <th>Número</th>
                  <th>Status</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                ${data.recentInstances
                  .map(
                    (i) => `
                  <tr>
                    <td>
                      <strong>${esc(i.displayName || i.name)}</strong>
                      <div class="mono subtitle">${esc(i.name)}</div>
                    </td>
                    <td>${i.appName ? esc(i.appName) : '<span class="subtitle">Sem app</span>'}</td>
                    <td class="mono">${esc(i.phoneNumber || '—')}</td>
                    <td>${statusBadge(i.status)}</td>
                    <td>
                      <button class="btn btn-secondary btn-xs" data-action="qr" data-name="${esc(i.name)}">QR Code</button>
                    </td>
                  </tr>
                `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        `
        }
      </div>
    `;

    container.querySelector('#ov-new-instance')?.addEventListener('click', () => openCreateInstanceModal());
    container.querySelector('#ov-new-app')?.addEventListener('click', () => openCreateAppModal());
    container.querySelector('#ov-docs')?.addEventListener('click', () => loadTab('docs'));
    container.querySelector('#ov-all-instances')?.addEventListener('click', () => loadTab('instances'));
    container.querySelectorAll('[data-action="qr"]').forEach((btn) =>
      btn.addEventListener('click', () => openQrModal(btn.dataset.name)),
    );
  }

  // ---------- Tab: Instances ----------
  async function renderInstances(container) {
    const [appsRes, instRes] = await Promise.all([
      api('/apps'),
      api(`/instances${state.instanceFilterApp ? `?appId=${encodeURIComponent(state.instanceFilterApp)}` : ''}`),
    ]);
    state.apps = appsRes.data || [];
    state.instances = instRes.data || [];

    const search = state.instanceSearch.trim().toLowerCase();
    const filtered = state.instances.filter((i) => {
      if (!search) return true;
      return (
        (i.name || '').toLowerCase().includes(search) ||
        (i.displayName || '').toLowerCase().includes(search) ||
        (i.phoneNumber || '').toLowerCase().includes(search)
      );
    });

    container.innerHTML = `
      <div class="toolbar">
        <div class="toolbar-group">
          <input class="input-inline" id="inst-search" placeholder="Buscar por nome ou número..." value="${esc(state.instanceSearch)}" />
          <select class="input-inline" id="inst-app-filter" style="min-width:190px;">
            <option value="">Todas as aplicações</option>
            ${state.apps
              .map(
                (a) =>
                  `<option value="${esc(a.id)}" ${state.instanceFilterApp === a.id ? 'selected' : ''}>${esc(a.name)}</option>`,
              )
              .join('')}
          </select>
        </div>
        <button class="btn btn-primary" id="btn-new-instance">+ Nova Instância</button>
      </div>

      <div class="card" style="padding: 0;">
        ${
          filtered.length === 0
            ? '<div class="empty-state">Nenhuma instância encontrada. Clique em <strong>+ Nova Instância</strong> para criar.</div>'
            : `
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Instância</th>
                  <th>Aplicação</th>
                  <th>Telefone / Perfil</th>
                  <th>Status</th>
                  <th>Webhook efetivo</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                ${filtered
                  .map(
                    (i) => `
                  <tr>
                    <td>
                      <strong>${esc(i.displayName || i.name)}</strong>
                      <div class="mono subtitle">${esc(i.name)}</div>
                      ${integrationBadge(i.integration)}
                    </td>
                    <td>${i.appName ? `<span class="badge badge-info">${esc(i.appName)}</span>` : '<span class="subtitle">Global/Admin</span>'}</td>
                    <td>
                      <div class="mono">${esc(i.phoneNumber || '—')}</div>
                      ${i.businessId ? `<div class="mono subtitle">WABA: ${esc(i.businessId)}</div>` : i.profileName ? `<div class="subtitle">${esc(i.profileName)}</div>` : ''}
                    </td>
                    <td>${statusBadge(i.status)}</td>
                    <td class="mono subtitle" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(i.effectiveWebhookUrl || '')}">
                      ${esc(i.effectiveWebhookUrl || 'Não configurado')}
                    </td>
                    <td>
                      <div class="cell-actions">
                        <button class="btn btn-primary btn-xs" data-act="qr" data-name="${esc(i.name)}">${i.integration === 'WHATSAPP-BUSINESS' ? 'Webhook Meta' : 'Conectar'}</button>
                        <button class="btn btn-secondary btn-xs" data-act="msg" data-name="${esc(i.name)}">Testar</button>
                        <button class="btn btn-secondary btn-xs" data-act="edit" data-name="${esc(i.name)}">Editar</button>
                        ${i.integration !== 'WHATSAPP-BUSINESS' ? `<button class="btn btn-ghost btn-xs" data-act="restart" data-name="${esc(i.name)}">Reiniciar</button>` : ''}
                        ${i.integration !== 'WHATSAPP-BUSINESS' ? `<button class="btn btn-ghost btn-xs" data-act="logout" data-name="${esc(i.name)}">Logout</button>` : ''}
                        <button class="btn btn-danger btn-xs" data-act="delete" data-name="${esc(i.name)}">Excluir</button>
                      </div>
                    </td>
                  </tr>
                `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        `
        }
      </div>
    `;

    container.querySelector('#inst-search').addEventListener('input', (e) => {
      state.instanceSearch = e.target.value;
      renderInstances(container);
    });
    container.querySelector('#inst-app-filter').addEventListener('change', (e) => {
      state.instanceFilterApp = e.target.value;
      renderInstances(container);
    });
    container.querySelector('#btn-new-instance').addEventListener('click', () => openCreateInstanceModal());

    container.querySelectorAll('[data-act]').forEach((btn) => {
      const name = btn.dataset.name;
      const act = btn.dataset.act;
      btn.addEventListener('click', async () => {
        if (act === 'qr') {
          const inst = state.instances.find((x) => x.name === name);
          if (inst && inst.integration === 'WHATSAPP-BUSINESS') openMetaInfoModal(inst);
          else openQrModal(name);
        }
        else if (act === 'msg') openSendMessageModal(name);
        else if (act === 'edit') {
          const inst = state.instances.find((x) => x.name === name);
          if (inst) openEditInstanceModal(inst);
        } else if (act === 'restart') {
          try {
            await api(`/instances/${encodeURIComponent(name)}/restart`, { method: 'POST' });
            toast(`Instância "${name}" reiniciada`, 'success');
            loadTab('instances');
          } catch (err) {
            toast(err.message, 'error');
          }
        } else if (act === 'logout') {
          if (!confirm(`Deseja desconectar o WhatsApp da instância "${name}"?`)) return;
          try {
            await api(`/instances/${encodeURIComponent(name)}/logout`, { method: 'POST' });
            toast(`Instância "${name}" desconectada`, 'success');
            loadTab('instances');
          } catch (err) {
            toast(err.message, 'error');
          }
        } else if (act === 'delete') {
          if (!confirm(`Excluir permanentemente a instância "${name}"? Esta ação não pode ser desfeita.`)) return;
          try {
            await api(`/instances/${encodeURIComponent(name)}`, { method: 'DELETE' });
            toast(`Instância "${name}" excluída`, 'success');
            loadTab('instances');
          } catch (err) {
            toast(err.message, 'error');
          }
        }
      });
    });
  }

  async function openCreateInstanceModal() {
    if (state.apps.length === 0) {
      const res = await api('/apps').catch(() => ({ data: [] }));
      state.apps = res.data || [];
    }

    openModal(
      'Nova Instância do WhatsApp',
      `
      <form id="create-inst-form" class="form-stack">
        <div class="field">
          <label>Tipo de conexão *</label>
          <select name="integration" id="ci-integration">
            <option value="WHATSAPP-BAILEYS">WhatsApp Web (QR Code / Baileys)</option>
            <option value="WHATSAPP-BUSINESS">API Oficial da Meta (Cloud API)</option>
          </select>
        </div>
        <div class="form-row">
          <div class="field">
            <label>Identificador (slug) *</label>
            <input name="name" required placeholder="atendimento-01" pattern="[a-zA-Z0-9_-]+" />
            <span class="field-hint">Apenas letras, números, - e _</span>
          </div>
          <div class="field">
            <label>Nome de exibição</label>
            <input name="displayName" placeholder="Atendimento Comercial" />
          </div>
        </div>
        <div class="field">
          <label>Aplicação dona (opcional)</label>
          <select name="appId">
            <option value="">Sem vínculo (Admin)</option>
            ${state.apps.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
          </select>
        </div>

        <div id="ci-baileys-fields" class="field">
          <label>Número p/ código de pareamento (opcional)</label>
          <input name="pairingNumber" placeholder="5511999999999" />
          <span class="field-hint">Preencha apenas se quiser conectar por código de 8 dígitos ao invés do QR Code.</span>
        </div>

        <div id="ci-meta-fields" class="form-stack hidden">
          <div class="alert alert-success" style="font-size:12px;">
            Obtenha esses dados no <strong>Meta for Developers → WhatsApp → Configuração da API</strong>. Use um <strong>Token Permanente</strong> de Usuário do Sistema.
          </div>
          <div class="field">
            <label>Token Permanente da Meta *</label>
            <input name="token" placeholder="EAA..." />
          </div>
          <div class="form-row">
            <div class="field">
              <label>Phone Number ID *</label>
              <input name="phoneNumberId" placeholder="109283475619283" />
            </div>
            <div class="field">
              <label>WABA ID (Business Account ID) *</label>
              <input name="businessId" placeholder="982374651928347" />
            </div>
          </div>
        </div>

        <div class="field">
          <label>Webhook específico da instância (opcional)</label>
          <input name="webhookUrl" type="url" placeholder="Deixe vazio para usar o webhook padrão da aplicação" />
        </div>
        <div id="ci-err" class="alert alert-error hidden"></div>
        <div class="toolbar-group" style="justify-content:flex-end;">
          <button type="button" class="btn btn-ghost" id="ci-cancel">Cancelar</button>
          <button type="submit" class="btn btn-primary" id="ci-submit">Criar e Gerar QR Code</button>
        </div>
      </form>
      `,
      { wide: true },
    );

    const integSel = document.getElementById('ci-integration');
    const baileysFields = document.getElementById('ci-baileys-fields');
    const metaFields = document.getElementById('ci-meta-fields');
    const submitBtn = document.getElementById('ci-submit');
    integSel.addEventListener('change', () => {
      const isMeta = integSel.value === 'WHATSAPP-BUSINESS';
      baileysFields.classList.toggle('hidden', isMeta);
      metaFields.classList.toggle('hidden', !isMeta);
      submitBtn.textContent = isMeta ? 'Criar Conexão Oficial Meta' : 'Criar e Gerar QR Code';
    });

    document.getElementById('ci-cancel').onclick = closeModal;
    document.getElementById('create-inst-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('ci-err');
      const btn = document.getElementById('ci-submit');
      errEl.classList.add('hidden');
      btn.disabled = true;

      try {
        const integration = String(fd.get('integration') || 'WHATSAPP-BAILEYS');
        const isMeta = integration === 'WHATSAPP-BUSINESS';
        const body = {
          name: String(fd.get('name')).trim(),
          displayName: String(fd.get('displayName') || '').trim() || undefined,
          appId: String(fd.get('appId') || '') || null,
          integration,
          number: isMeta
            ? String(fd.get('phoneNumberId') || '').trim() || undefined
            : String(fd.get('pairingNumber') || '').trim() || undefined,
          token: isMeta ? String(fd.get('token') || '').trim() || undefined : undefined,
          businessId: isMeta ? String(fd.get('businessId') || '').trim() || undefined : undefined,
          webhookUrl: String(fd.get('webhookUrl') || '').trim() || null,
          qrcode: !isMeta,
        };
        const created = await api('/instances', { method: 'POST', body });
        toast(`Instância "${body.name}" criada!`, 'success');
        if (state.currentTab === 'instances' || state.currentTab === 'overview') {
          loadTab(state.currentTab);
        }
        if (isMeta) {
          openMetaInfoModal(created.instance);
        } else {
          openQrModal(body.name, created.qrcode);
        }
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
        btn.disabled = false;
      }
    };
  }

  function openMetaInfoModal(inst) {
    const callbackUrl = state.meta.metaWebhookUrl || `${state.meta.appPublicUrl}/webhook/meta`;
    const verifyToken = state.meta.metaVerifyToken || '(defina WA_BUSINESS_TOKEN_WEBHOOK no .env)';

    openModal(
      `API Oficial da Meta — ${inst.name}`,
      `
      <div class="form-stack">
        <div class="alert alert-success">
          Conexão <strong>WHATSAPP-BUSINESS</strong> cadastrada! Não é necessário escanear QR Code.
        </div>
        <p class="subtitle">
          Para receber mensagens e eventos em tempo real, configure o webhook no painel <strong>Meta for Developers → WhatsApp → Configuração → Webhook</strong>:
        </p>
        <div class="field">
          <label>URL de Callback (HTTPS obrigatório)</label>
          <div class="secret-box">
            <span>${esc(callbackUrl)}</span>
            <button class="btn btn-primary btn-xs" id="copy-meta-url">Copiar</button>
          </div>
        </div>
        <div class="field">
          <label>Verify Token (WA_BUSINESS_TOKEN_WEBHOOK)</label>
          <div class="secret-box">
            <span>${esc(verifyToken)}</span>
            ${state.meta.metaVerifyToken ? '<button class="btn btn-secondary btn-xs" id="copy-meta-token">Copiar</button>' : ''}
          </div>
        </div>
        <div class="field">
          <label>Identificadores desta instância</label>
          <div class="code-block">Phone Number ID: ${esc(inst.phoneNumber || '—')}
WABA ID:         ${esc(inst.businessId || '—')}</div>
        </div>
        <p class="subtitle">Após validar, assine o campo <strong>messages</strong> na aba de Webhooks da Meta.</p>
        <div class="toolbar-group" style="justify-content:flex-end;">
          <button class="btn btn-primary" id="meta-done">Concluir</button>
        </div>
      </div>
      `,
      { wide: true },
    );

    document.getElementById('copy-meta-url').onclick = () => copyText(callbackUrl, 'Callback URL copiada!');
    document.getElementById('copy-meta-token')?.addEventListener('click', () =>
      copyText(verifyToken, 'Verify Token copiado!'),
    );
    document.getElementById('meta-done').onclick = closeModal;
  }

  function openEditInstanceModal(inst) {
    openModal(
      `Editar Instância: ${inst.name}`,
      `
      <form id="edit-inst-form" class="form-stack">
        <div class="field">
          <label>Nome de exibição</label>
          <input name="displayName" value="${esc(inst.displayName || '')}" />
        </div>
        <div class="field">
          <label>Aplicação dona</label>
          <select name="appId">
            <option value="">Sem vínculo (Admin)</option>
            ${state.apps
              .map(
                (a) =>
                  `<option value="${esc(a.id)}" ${inst.appId === a.id ? 'selected' : ''}>${esc(a.name)}</option>`,
              )
              .join('')}
          </select>
        </div>
        <div class="field">
          <label>Webhook específico da instância</label>
          <input name="webhookUrl" type="url" value="${esc(inst.webhookUrl || '')}" placeholder="Deixe vazio para herdar o da aplicação" />
        </div>
        <div class="field">
          <label>Metadados (JSON)</label>
          <textarea name="metadata" class="mono">${esc(JSON.stringify(inst.metadata || {}, null, 2))}</textarea>
        </div>
        <div id="ei-err" class="alert alert-error hidden"></div>
        <div class="toolbar-group" style="justify-content:flex-end;">
          <button type="button" class="btn btn-ghost" id="ei-cancel">Cancelar</button>
          <button type="submit" class="btn btn-primary">Salvar alterações</button>
        </div>
      </form>
      `,
    );

    document.getElementById('ei-cancel').onclick = closeModal;
    document.getElementById('edit-inst-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('ei-err');
      errEl.classList.add('hidden');
      try {
        let metadata = {};
        const rawMeta = String(fd.get('metadata') || '{}').trim();
        if (rawMeta) metadata = JSON.parse(rawMeta);
        await api(`/instances/${encodeURIComponent(inst.name)}`, {
          method: 'PATCH',
          body: {
            displayName: String(fd.get('displayName') || '').trim() || null,
            appId: String(fd.get('appId') || '') || null,
            webhookUrl: String(fd.get('webhookUrl') || '').trim() || null,
            metadata,
          },
        });
        toast('Instância atualizada!', 'success');
        closeModal();
        loadTab('instances');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    };
  }

  async function openQrModal(instanceName, initialQr = null) {
    openModal(
      `Conectar WhatsApp — ${instanceName}`,
      `<div class="qr-container" id="qr-area"><div class="empty-state">Gerando QR Code...</div></div>`,
    );

    const area = document.getElementById('qr-area');

    function renderQrContent(qr) {
      if (!area) return;
      const base64 = qr?.base64;
      const pairingCode = qr?.pairingCode;
      if (base64) {
        const src = base64.startsWith('data:') ? base64 : `data:image/png;base64,${base64}`;
        area.innerHTML = `
          <div class="qr-frame"><img src="${src}" alt="QR Code WhatsApp" /></div>
          ${pairingCode ? `<div class="pairing-code">${esc(pairingCode)}</div>` : ''}
          <p class="subtitle">Abra o WhatsApp no celular → <strong>Dispositivos conectados</strong> → <strong>Conectar um dispositivo</strong> e aponte a câmera.</p>
          <div class="toolbar-group">
            <span class="badge badge-warning"><span class="badge-dot"></span>Aguardando leitura...</span>
            <button class="btn btn-secondary btn-sm" id="qr-refresh">Atualizar QR</button>
          </div>
        `;
        document.getElementById('qr-refresh')?.addEventListener('click', fetchQr);
      } else if (pairingCode) {
        area.innerHTML = `
          <div class="pairing-code">${esc(pairingCode)}</div>
          <p class="subtitle">Digite este código no WhatsApp em <strong>Conectar com número de telefone</strong>.</p>
          <button class="btn btn-secondary btn-sm" id="qr-refresh">Atualizar código</button>
        `;
        document.getElementById('qr-refresh')?.addEventListener('click', fetchQr);
      } else {
        area.innerHTML = `
          <div class="alert alert-warning">QR Code ainda não retornado pela Evolution API. Clique em atualizar ou verifique se a instância já está conectada.</div>
          <button class="btn btn-secondary btn-sm" id="qr-refresh">Tentar novamente</button>
        `;
        document.getElementById('qr-refresh')?.addEventListener('click', fetchQr);
      }
    }

    async function fetchQr() {
      try {
        const statusRes = await api(`/instances/${encodeURIComponent(instanceName)}/status`);
        if (statusRes.status === 'open') {
          stopQrPolling();
          area.innerHTML = `
            <div class="alert alert-success">✅ Instância <strong>${esc(instanceName)}</strong> já está conectada ao WhatsApp!</div>
            <button class="btn btn-primary" id="qr-done">Concluir</button>
          `;
          document.getElementById('qr-done')?.addEventListener('click', () => {
            closeModal();
            loadTab(state.currentTab);
          });
          return;
        }
        const qr = await api(`/instances/${encodeURIComponent(instanceName)}/connect`);
        renderQrContent(qr);
      } catch (err) {
        if (area) area.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
      }
    }

    if (initialQr?.base64 || initialQr?.pairingCode) {
      renderQrContent(initialQr);
    } else {
      await fetchQr();
    }

    // Poll connection state every 4s until connected
    state.qrPollTimer = setInterval(async () => {
      try {
        const st = await api(`/instances/${encodeURIComponent(instanceName)}/status`);
        if (st.status === 'open') {
          stopQrPolling();
          toast(`Instância "${instanceName}" conectada com sucesso!`, 'success');
          const qrArea = document.getElementById('qr-area');
          if (qrArea) {
            qrArea.innerHTML = `
              <div class="alert alert-success">✅ WhatsApp conectado com sucesso!</div>
              <button class="btn btn-primary" id="qr-done">Fechar</button>
            `;
            document.getElementById('qr-done')?.addEventListener('click', () => {
              closeModal();
              loadTab(state.currentTab);
            });
          }
        }
      } catch {
        // silent retry
      }
    }, 4000);
  }

  function openSendMessageModal(instanceName) {
    openModal(
      `Enviar Mensagem de Teste — ${instanceName}`,
      `
      <form id="test-msg-form" class="form-stack">
        <div class="form-row">
          <div class="field">
            <label>Número destino (com DDI + DDD) *</label>
            <input name="number" required placeholder="5511999999999" />
          </div>
          <div class="field">
            <label>Tipo de envio</label>
            <select name="type" id="tm-type">
              <option value="text">Texto</option>
              <option value="media">Mídia (Imagem / PDF / Vídeo)</option>
              <option value="template">Template (Meta Oficial)</option>
            </select>
          </div>
        </div>
        <div id="tm-text-fields" class="field">
          <label>Mensagem *</label>
          <textarea name="text" placeholder="Olá! Este é um teste do WhatsApp Gateway."></textarea>
        </div>
        <div id="tm-media-fields" class="form-stack hidden">
          <div class="form-row">
            <div class="field">
              <label>Tipo de mídia</label>
              <select name="mediatype">
                <option value="image">Imagem</option>
                <option value="document">Documento</option>
                <option value="video">Vídeo</option>
                <option value="audio">Áudio</option>
              </select>
            </div>
            <div class="field">
              <label>Nome do arquivo (opcional)</label>
              <input name="fileName" placeholder="arquivo.pdf" />
            </div>
          </div>
          <div class="field">
            <label>URL ou Base64 da mídia *</label>
            <input name="media" placeholder="https://..." />
          </div>
          <div class="field">
            <label>Legenda</label>
            <input name="caption" placeholder="Legenda opcional" />
          </div>
        </div>
        <div id="tm-template-fields" class="form-stack hidden">
          <div class="form-row">
            <div class="field">
              <label>Nome do template aprovado *</label>
              <input name="tplName" placeholder="hello_world" />
            </div>
            <div class="field">
              <label>Idioma *</label>
              <input name="tplLang" value="pt_BR" placeholder="pt_BR ou en_US" />
            </div>
          </div>
          <div class="field">
            <label>Components (JSON opcional)</label>
            <textarea name="tplComponents" class="mono" placeholder='[]'>[]</textarea>
          </div>
        </div>
        <div id="tm-result" class="hidden"></div>
        <div class="toolbar-group" style="justify-content:flex-end;">
          <button type="button" class="btn btn-ghost" id="tm-cancel">Fechar</button>
          <button type="submit" class="btn btn-primary" id="tm-submit">Enviar mensagem</button>
        </div>
      </form>
      `,
    );

    const typeSel = document.getElementById('tm-type');
    typeSel.addEventListener('change', () => {
      const v = typeSel.value;
      document.getElementById('tm-text-fields').classList.toggle('hidden', v !== 'text');
      document.getElementById('tm-media-fields').classList.toggle('hidden', v !== 'media');
      document.getElementById('tm-template-fields').classList.toggle('hidden', v !== 'template');
    });
    document.getElementById('tm-cancel').onclick = closeModal;

    document.getElementById('test-msg-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const resBox = document.getElementById('tm-result');
      const btn = document.getElementById('tm-submit');
      btn.disabled = true;
      resBox.className = 'hidden';

      try {
        const number = String(fd.get('number')).trim();
        const sendType = String(fd.get('type'));
        if (sendType === 'text') {
          await api(`/instances/${encodeURIComponent(instanceName)}/messages/text`, {
            method: 'POST',
            body: { number, text: String(fd.get('text') || '') },
          });
        } else if (sendType === 'media') {
          await api(`/instances/${encodeURIComponent(instanceName)}/messages/media`, {
            method: 'POST',
            body: {
              number,
              mediatype: String(fd.get('mediatype')),
              media: String(fd.get('media') || '').trim(),
              caption: String(fd.get('caption') || '').trim() || undefined,
              fileName: String(fd.get('fileName') || '').trim() || undefined,
            },
          });
        } else {
          const components = JSON.parse(String(fd.get('tplComponents') || '[]').trim() || '[]');
          await api(`/instances/${encodeURIComponent(instanceName)}/messages/template`, {
            method: 'POST',
            body: {
              number,
              name: String(fd.get('tplName') || '').trim(),
              language: String(fd.get('tplLang') || 'pt_BR').trim(),
              components,
            },
          });
        }
        resBox.className = 'alert alert-success';
        resBox.textContent = 'Mensagem enviada com sucesso!';
        toast('Mensagem enviada!', 'success');
      } catch (err) {
        resBox.className = 'alert alert-error';
        resBox.textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    };
  }

  // ---------- Tab: Apps & API Keys ----------
  async function renderApps(container) {
    const res = await api('/apps');
    state.apps = res.data || [];

    container.innerHTML = `
      <div class="toolbar">
        <p class="subtitle">Cada aplicação integrada possui suas próprias API Keys, limite de instâncias, webhook e assinatura HMAC isolados.</p>
        <button class="btn btn-primary" id="btn-new-app">+ Nova Aplicação</button>
      </div>

      <div class="card" style="padding:0;">
        ${
          state.apps.length === 0
            ? '<div class="empty-state">Nenhuma aplicação integrada cadastrada ainda. Crie uma aplicação para gerar sua API Key.</div>'
            : `
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Aplicação</th>
                  <th>Webhook</th>
                  <th>Instâncias</th>
                  <th>API Keys</th>
                  <th>Status</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                ${state.apps
                  .map(
                    (a) => `
                  <tr>
                    <td>
                      <strong>${esc(a.name)}</strong>
                      <div class="mono subtitle">${esc(a.slug)}</div>
                    </td>
                    <td class="mono subtitle" style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(a.webhookUrl || '')}">
                      ${esc(a.webhookUrl || 'Não definido')}
                    </td>
                    <td class="mono">${a.instancesCount} / ${a.maxInstances}</td>
                    <td class="mono">${a.activeKeysCount} ativa(s)</td>
                    <td>${a.isActive ? '<span class="badge badge-success">Ativa</span>' : '<span class="badge badge-danger">Desativada</span>'}</td>
                    <td>
                      <div class="cell-actions">
                        <button class="btn btn-primary btn-xs" data-app-act="keys" data-id="${esc(a.id)}">API Keys</button>
                        <button class="btn btn-secondary btn-xs" data-app-act="edit" data-id="${esc(a.id)}">Editar</button>
                        <button class="btn btn-danger btn-xs" data-app-act="delete" data-id="${esc(a.id)}">Excluir</button>
                      </div>
                    </td>
                  </tr>
                `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        `
        }
      </div>
    `;

    container.querySelector('#btn-new-app').addEventListener('click', () => openCreateAppModal());
    container.querySelectorAll('[data-app-act]').forEach((btn) => {
      const id = btn.dataset.id;
      const act = btn.dataset.appAct;
      const app = state.apps.find((x) => x.id === id);
      btn.addEventListener('click', async () => {
        if (act === 'keys') openManageAppKeysModal(id);
        else if (act === 'edit' && app) openEditAppModal(app);
        else if (act === 'delete' && app) {
          if (!confirm(`Excluir a aplicação "${app.name}" e TODAS as suas ${app.instancesCount} instância(s)?`)) return;
          try {
            await api(`/apps/${encodeURIComponent(id)}`, { method: 'DELETE' });
            toast('Aplicação excluída', 'success');
            loadTab('apps');
          } catch (err) {
            toast(err.message, 'error');
          }
        }
      });
    });
  }

  function renderEventCheckboxes(selected) {
    const events = state.meta.availableEvents || [];
    const set = new Set(selected || ['QRCODE_UPDATED', 'CONNECTION_UPDATE', 'MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'SEND_MESSAGE']);
    return `
      <div class="checkbox-grid">
        ${events
          .map(
            (ev) => `
          <label class="checkbox-item">
            <input type="checkbox" name="webhookEvents" value="${esc(ev)}" ${set.has(ev) ? 'checked' : ''} />
            <span class="mono" style="font-size:11px;">${esc(ev)}</span>
          </label>
        `,
          )
          .join('')}
      </div>
    `;
  }

  function openCreateAppModal() {
    openModal(
      'Nova Aplicação Integrada',
      `
      <form id="create-app-form" class="form-stack">
        <div class="form-row">
          <div class="field">
            <label>Nome da aplicação *</label>
            <input name="name" required placeholder="ERP Interno / CRM / SaaS" />
          </div>
          <div class="field">
            <label>Limite de instâncias</label>
            <input name="maxInstances" type="number" min="1" max="500" value="10" />
          </div>
        </div>
        <div class="field">
          <label>Descrição</label>
          <input name="description" placeholder="Sistema responsável pelo atendimento comercial" />
        </div>
        <div class="field">
          <label>URL de Webhook padrão (opcional)</label>
          <input name="webhookUrl" type="url" placeholder="https://seu-sistema.com/api/webhooks/whatsapp" />
          <span class="field-hint">Os eventos de todas as instâncias desta aplicação serão encaminhados para esta URL com assinatura HMAC-SHA256.</span>
        </div>
        <div class="field">
          <label>Eventos enviados no webhook</label>
          ${renderEventCheckboxes()}
        </div>
        <div id="ca-err" class="alert alert-error hidden"></div>
        <div class="toolbar-group" style="justify-content:flex-end;">
          <button type="button" class="btn btn-ghost" id="ca-cancel">Cancelar</button>
          <button type="submit" class="btn btn-primary" id="ca-submit">Criar Aplicação &amp; Gerar Key</button>
        </div>
      </form>
      `,
      { wide: true },
    );

    document.getElementById('ca-cancel').onclick = closeModal;
    document.getElementById('create-app-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const events = fd.getAll('webhookEvents').map(String);
      const errEl = document.getElementById('ca-err');
      const btn = document.getElementById('ca-submit');
      errEl.classList.add('hidden');
      btn.disabled = true;

      try {
        const res = await api('/apps', {
          method: 'POST',
          body: {
            name: String(fd.get('name')).trim(),
            description: String(fd.get('description') || '').trim() || null,
            webhookUrl: String(fd.get('webhookUrl') || '').trim() || null,
            webhookEvents: events.length ? events : undefined,
            maxInstances: Number.parseInt(String(fd.get('maxInstances') || '10'), 10) || 10,
          },
        });
        toast('Aplicação criada com sucesso!', 'success');
        if (state.currentTab === 'apps' || state.currentTab === 'overview') {
          loadTab(state.currentTab);
        }
        showOneTimeSecretModal(
          `Aplicação "${res.app.name}" criada!`,
          res.initialApiKey.apiKey,
          res.app.webhookSecret,
        );
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
        btn.disabled = false;
      }
    };
  }

  function showOneTimeSecretModal(title, apiKey, webhookSecret = null) {
    openModal(
      title,
      `
      <div class="form-stack">
        <div class="alert alert-warning">
          <strong>Importante:</strong> Copie sua API Key agora. Por segurança, ela é armazenada como hash SHA-256 e <strong>não poderá ser exibida novamente</strong>.
        </div>
        <div class="field">
          <label>API Key (enviar no header X-API-Key ou Authorization: Bearer)</label>
          <div class="secret-box">
            <span>${esc(apiKey)}</span>
            <button class="btn btn-primary btn-xs" id="copy-raw-key">Copiar</button>
          </div>
        </div>
        ${
          webhookSecret
            ? `
          <div class="field">
            <label>Webhook Secret (para validar X-Webhook-Signature HMAC-SHA256)</label>
            <div class="secret-box">
              <span>${esc(webhookSecret)}</span>
              <button class="btn btn-secondary btn-xs" id="copy-wh-secret">Copiar</button>
            </div>
          </div>
        `
            : ''
        }
        <div class="toolbar-group" style="justify-content:flex-end;">
          <button class="btn btn-primary" id="secret-done">Já copiei, fechar</button>
        </div>
      </div>
      `,
    );
    document.getElementById('copy-raw-key').onclick = () => copyText(apiKey, 'API Key copiada!');
    document.getElementById('copy-wh-secret')?.addEventListener('click', () =>
      copyText(webhookSecret, 'Webhook Secret copiado!'),
    );
    document.getElementById('secret-done').onclick = closeModal;
  }

  function openEditAppModal(app) {
    openModal(
      `Editar Aplicação: ${app.name}`,
      `
      <form id="edit-app-form" class="form-stack">
        <div class="form-row">
          <div class="field">
            <label>Nome *</label>
            <input name="name" required value="${esc(app.name)}" />
          </div>
          <div class="field">
            <label>Limite de instâncias</label>
            <input name="maxInstances" type="number" min="1" max="500" value="${esc(app.maxInstances)}" />
          </div>
        </div>
        <div class="field">
          <label>Descrição</label>
          <input name="description" value="${esc(app.description || '')}" />
        </div>
        <div class="field">
          <label>URL de Webhook padrão</label>
          <input name="webhookUrl" type="url" value="${esc(app.webhookUrl || '')}" placeholder="https://seu-sistema.com/webhook" />
        </div>
        <div class="field">
          <label>Eventos do Webhook</label>
          ${renderEventCheckboxes(app.webhookEvents)}
        </div>
        <div class="field">
          <label class="checkbox-item" style="width:fit-content;">
            <input type="checkbox" name="isActive" ${app.isActive ? 'checked' : ''} />
            Aplicação ativa (permite requisições API)
          </label>
        </div>
        <div id="ea-err" class="alert alert-error hidden"></div>
        <div class="toolbar-group" style="justify-content:flex-end;">
          <button type="button" class="btn btn-ghost" id="ea-cancel">Cancelar</button>
          <button type="submit" class="btn btn-primary">Salvar alterações</button>
        </div>
      </form>
      `,
      { wide: true },
    );

    document.getElementById('ea-cancel').onclick = closeModal;
    document.getElementById('edit-app-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const events = fd.getAll('webhookEvents').map(String);
      const errEl = document.getElementById('ea-err');
      errEl.classList.add('hidden');
      try {
        await api(`/apps/${encodeURIComponent(app.id)}`, {
          method: 'PATCH',
          body: {
            name: String(fd.get('name')).trim(),
            description: String(fd.get('description') || '').trim() || null,
            webhookUrl: String(fd.get('webhookUrl') || '').trim() || null,
            webhookEvents: events.length ? events : undefined,
            maxInstances: Number.parseInt(String(fd.get('maxInstances') || '10'), 10) || 10,
            isActive: fd.get('isActive') === 'on',
          },
        });
        toast('Aplicação atualizada!', 'success');
        closeModal();
        loadTab('apps');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    };
  }

  async function openManageAppKeysModal(appId) {
    openModal('API Keys & Segredo de Webhook', '<div class="empty-state">Carregando...</div>', { wide: true });
    try {
      const data = await api(`/apps/${encodeURIComponent(appId)}`);
      const app = data.app;
      const keys = data.keys || [];
      const scopes = state.meta.availableScopes || [];

      document.getElementById('modal-title').textContent = `Credenciais — ${app.name}`;
      document.getElementById('modal-body').innerHTML = `
        <div class="form-stack">
          <div class="field">
            <label>Webhook Secret (HMAC-SHA256)</label>
            <div class="secret-box">
              <span id="wh-secret-val">${esc(app.webhookSecret)}</span>
              <button class="btn btn-secondary btn-xs" id="copy-app-wh">Copiar</button>
              <button class="btn btn-ghost btn-xs" id="rotate-app-wh">Rotacionar</button>
            </div>
          </div>

          <hr style="border:none;border-top:1px solid var(--border);" />

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nome</th>
                  <th>Prefixo</th>
                  <th>Permissões</th>
                  <th>Último uso</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${keys
                  .map(
                    (k) => `
                  <tr>
                    <td><strong>${esc(k.name)}</strong></td>
                    <td class="mono">${esc(k.key_prefix)}...</td>
                    <td>${(k.scopes || []).map((sc) => `<span class="badge badge-neutral" style="margin:2px;">${esc(sc)}</span>`).join('')}</td>
                    <td class="subtitle">${formatDate(k.last_used_at)}</td>
                    <td>${k.is_active ? '<span class="badge badge-success">Ativa</span>' : '<span class="badge badge-danger">Revogada</span>'}</td>
                    <td>
                      ${
                        k.is_active
                          ? `<button class="btn btn-danger btn-xs" data-revoke-key="${esc(k.id)}">Revogar</button>`
                          : ''
                      }
                    </td>
                  </tr>
                `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>

          <form id="new-key-form" class="card" style="background:var(--bg);padding:16px;">
            <div class="card-title" style="margin-bottom:12px;">Gerar Nova API Key</div>
            <div class="form-stack">
              <div class="field">
                <label>Identificação da chave *</label>
                <input name="name" required placeholder="Servidor Produção / Integração CRM" />
              </div>
              <div class="checkbox-grid">
                ${scopes
                  .map(
                    (sc) => `
                  <label class="checkbox-item">
                    <input type="checkbox" name="scopes" value="${esc(sc)}" checked />
                    <span class="mono">${esc(sc)}</span>
                  </label>
                `,
                  )
                  .join('')}
              </div>
              <div class="toolbar-group" style="justify-content:flex-end;">
                <button type="submit" class="btn btn-primary btn-sm">Gerar API Key</button>
              </div>
            </div>
          </form>
        </div>
      `;

      document.getElementById('copy-app-wh').onclick = () =>
        copyText(document.getElementById('wh-secret-val').textContent, 'Webhook Secret copiado!');
      document.getElementById('rotate-app-wh').onclick = async () => {
        if (!confirm('Rotacionar o segredo de webhook? Aplicações que validam HMAC precisarão atualizar o valor.')) return;
        const r = await api(`/apps/${encodeURIComponent(appId)}/rotate-webhook-secret`, { method: 'POST' });
        document.getElementById('wh-secret-val').textContent = r.webhookSecret;
        toast('Webhook Secret rotacionado!', 'success');
      };

      document.querySelectorAll('[data-revoke-key]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Revogar esta API Key imediatamente?')) return;
          await api(`/apps/${encodeURIComponent(appId)}/keys/${encodeURIComponent(btn.dataset.revokeKey)}`, {
            method: 'DELETE',
          });
          toast('Chave revogada', 'success');
          openManageAppKeysModal(appId);
          loadTab('apps');
        });
      });

      document.getElementById('new-key-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const selectedScopes = fd.getAll('scopes').map(String);
        if (selectedScopes.length === 0) {
          toast('Selecione ao menos uma permissão', 'error');
          return;
        }
        try {
          const created = await api(`/apps/${encodeURIComponent(appId)}/keys`, {
            method: 'POST',
            body: { name: String(fd.get('name')).trim(), scopes: selectedScopes },
          });
          toast('Nova API Key gerada!', 'success');
          loadTab('apps');
          showOneTimeSecretModal(`Nova API Key: ${created.name}`, created.apiKey);
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    } catch (err) {
      document.getElementById('modal-body').innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
    }
  }

  // ---------- Tab: Logs ----------
  async function renderLogs(container) {
    const isWebhooks = state.logsSubTab === 'webhooks';
    const data = await api(isWebhooks ? '/logs/webhooks?limit=100' : '/logs/messages?limit=100');
    const rows = data.data || [];

    container.innerHTML = `
      <div class="toolbar">
        <div class="toolbar-group">
          <button class="btn ${isWebhooks ? 'btn-primary' : 'btn-secondary'} btn-sm" id="tab-wh-logs">Entregas de Webhooks</button>
          <button class="btn ${!isWebhooks ? 'btn-primary' : 'btn-secondary'} btn-sm" id="tab-msg-logs">Envios de Mensagens</button>
        </div>
      </div>

      <div class="card" style="padding:0;">
        ${
          rows.length === 0
            ? '<div class="empty-state">Nenhum registro encontrado ainda.</div>'
            : isWebhooks
              ? `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Data/Hora</th>
                    <th>Evento</th>
                    <th>Instância / App</th>
                    <th>Destino</th>
                    <th>HTTP</th>
                    <th>Tempo</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows
                    .map(
                      (r) => `
                    <tr>
                      <td class="subtitle" style="white-space:nowrap;">${formatDate(r.created_at)}</td>
                      <td><span class="badge badge-info mono">${esc(r.event)}</span></td>
                      <td>
                        <div class="mono">${esc(r.instance_name || '—')}</div>
                        <div class="subtitle">${esc(r.app_name || '—')}</div>
                      </td>
                      <td class="mono subtitle" style="max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(r.target_url || '')}">
                        ${esc(r.target_url || '—')}
                      </td>
                      <td>
                        ${
                          r.success
                            ? `<span class="badge badge-success">${esc(r.status_code || 200)}</span>`
                            : `<span class="badge badge-danger" title="${esc(r.error_message || '')}">${esc(r.status_code || 'ERRO')}</span>`
                        }
                      </td>
                      <td class="mono subtitle">${r.duration_ms != null ? `${r.duration_ms}ms` : '—'}</td>
                      <td>
                        <div class="cell-actions">
                          <button class="btn btn-secondary btn-xs" data-wh-view="${esc(r.id)}">Payload</button>
                          <button class="btn btn-ghost btn-xs" data-wh-retry="${esc(r.id)}">Reenviar</button>
                        </div>
                      </td>
                    </tr>
                  `,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          `
              : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Data/Hora</th>
                    <th>Instância</th>
                    <th>Aplicação</th>
                    <th>Destinatário</th>
                    <th>Tipo</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows
                    .map(
                      (r) => `
                    <tr>
                      <td class="subtitle">${formatDate(r.created_at)}</td>
                      <td class="mono">${esc(r.instance_name)}</td>
                      <td>${esc(r.app_name || 'Admin')}</td>
                      <td class="mono">${esc(r.recipient)}</td>
                      <td><span class="badge badge-neutral">${esc(r.message_type)}</span></td>
                      <td>
                        ${
                          r.status === 'sent'
                            ? '<span class="badge badge-success">Enviada</span>'
                            : `<span class="badge badge-danger" title="${esc(r.error_message || '')}">Falhou</span>`
                        }
                      </td>
                    </tr>
                  `,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          `
        }
      </div>
    `;

    container.querySelector('#tab-wh-logs').onclick = () => {
      state.logsSubTab = 'webhooks';
      renderLogs(container);
    };
    container.querySelector('#tab-msg-logs').onclick = () => {
      state.logsSubTab = 'messages';
      renderLogs(container);
    };

    if (isWebhooks) {
      container.querySelectorAll('[data-wh-view]').forEach((btn) => {
        btn.onclick = () => {
          const log = rows.find((r) => r.id === btn.dataset.whView);
          if (!log) return;
          openModal(
            `Payload Webhook — ${log.event}`,
            `
            <div class="form-stack">
              ${log.error_message ? `<div class="alert alert-error">${esc(log.error_message)}</div>` : ''}
              <div class="code-block">${esc(JSON.stringify(log.payload, null, 2))}</div>
            </div>
            `,
            { wide: true },
          );
        };
      });
      container.querySelectorAll('[data-wh-retry]').forEach((btn) => {
        btn.onclick = async () => {
          try {
            const res = await api(`/logs/webhooks/${encodeURIComponent(btn.dataset.whRetry)}/retry`, {
              method: 'POST',
            });
            toast(
              res.success
                ? `Webhook reenviado com sucesso (HTTP ${res.statusCode})`
                : `Falha ao reenviar: ${res.errorMessage}`,
              res.success ? 'success' : 'error',
            );
            renderLogs(container);
          } catch (err) {
            toast(err.message, 'error');
          }
        };
      });
    }
  }

  // ---------- Tab: Docs ----------
  function renderDocs(container) {
    const base = `${state.meta.appPublicUrl}/api/v1`;
    const endpoints = [
      ['GET', '/me', 'Retorna dados da aplicação autenticada e limite de instâncias'],
      ['GET', '/instances', 'Lista apenas as instâncias pertencentes à aplicação'],
      ['POST', '/instances', 'Cria uma nova instância WhatsApp e retorna o QR Code inicial'],
      ['GET', '/instances/:name', 'Detalhes de uma instância'],
      ['PATCH', '/instances/:name', 'Atualiza displayName, webhookUrl, webhookEvents ou metadata'],
      ['GET', '/instances/:name/connect', 'Obtém QR Code (base64) ou Pairing Code (?number=...)'],
      ['GET', '/instances/:name/status', 'Status em tempo real (open, connecting, close)'],
      ['POST', '/instances/:name/restart', 'Reinicia a sessão da instância'],
      ['POST', '/instances/:name/logout', 'Desconecta o WhatsApp da instância'],
      ['DELETE', '/instances/:name', 'Exclui a instância permanentemente'],
      ['PUT', '/instances/:name/webhook', 'Configura URL e eventos de webhook da instância'],
      ['POST', '/instances/:name/messages/text', 'Envia mensagem de texto'],
      ['POST', '/instances/:name/messages/media', 'Envia imagem, vídeo, áudio ou documento'],
      ['POST', '/instances/:name/messages/audio', 'Envia áudio como mensagem de voz'],
      ['POST', '/instances/:name/messages/template', 'Envia template aprovado da Meta (WHATSAPP-BUSINESS)'],
      ['POST', '/instances/:name/contacts/check', 'Verifica se números possuem WhatsApp'],
      ['GET', '/webhook-logs', 'Consulta entregas de webhooks da aplicação'],
    ];

    const curlCreate = `curl -X POST "${base}/instances" \\
  -H "X-API-Key: SUA_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "loja-centro",
    "displayName": "Loja Centro",
    "qrcode": true,
    "webhookUrl": "https://meu-sistema.com/webhook/whatsapp"
  }'`;

    const curlMsg = `curl -X POST "${base}/instances/loja-centro/messages/text" \\
  -H "X-API-Key: SUA_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "number": "5511999999999",
    "text": "Olá! Pedido confirmado com sucesso."
  }'`;

    const nodeHmac = `import crypto from 'crypto';

function verifyWebhookSignature(rawBody, signatureHeader, webhookSecret) {
  const expected = 'sha256=' + crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');

  return crypto.timingSafeEqual(
    Buffer.from(expected),
    Buffer.from(signatureHeader || '')
  );
}`;

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div class="card-title">Autenticação das Aplicações Integradas</div>
          <a href="/api/v1/openapi.json" target="_blank" class="btn btn-secondary btn-sm">Baixar OpenAPI 3.0 JSON</a>
        </div>
        <p class="subtitle" style="margin-bottom:12px;">
          Envie a API Key gerada na aba <strong>Aplicações &amp; API Keys</strong> em um dos headers abaixo. Cada aplicação tem acesso <strong>isolado apenas às suas próprias instâncias</strong>.
        </p>
        <div class="code-block">X-API-Key: wga_live_...
# ou
Authorization: Bearer wga_live_...</div>
      </div>

      <div class="card">
        <div class="card-title" style="margin-bottom:14px;">Endpoints (${esc(base)})</div>
        <div class="form-stack" style="gap:8px;">
          ${endpoints
            .map(
              ([method, path, desc]) => `
            <div class="doc-endpoint">
              <span class="method-badge method-${method}">${method}</span>
              <span class="mono" style="min-width:280px;">${esc(path)}</span>
              <span class="subtitle">${esc(desc)}</span>
            </div>
          `,
            )
            .join('')}
        </div>
      </div>

      <div class="form-row">
        <div class="card">
          <div class="card-header">
            <div class="card-title">Criar Instância (cURL)</div>
            <button class="btn btn-ghost btn-xs" id="copy-doc-create">Copiar</button>
          </div>
          <div class="code-block">${esc(curlCreate)}</div>
        </div>
        <div class="card">
          <div class="card-header">
            <div class="card-title">Enviar Texto (cURL)</div>
            <button class="btn btn-ghost btn-xs" id="copy-doc-msg">Copiar</button>
          </div>
          <div class="code-block">${esc(curlMsg)}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">Validação de Assinatura HMAC-SHA256 dos Webhooks</div>
          <button class="btn btn-ghost btn-xs" id="copy-doc-hmac">Copiar</button>
        </div>
        <p class="subtitle" style="margin-bottom:12px;">
          Todos os webhooks enviados pelo gateway incluem os headers <span class="mono">X-Webhook-Event</span>, <span class="mono">X-Webhook-Instance</span>, <span class="mono">X-Webhook-App</span> e <span class="mono">X-Webhook-Signature</span>.
        </p>
        <div class="code-block">${esc(nodeHmac)}</div>
      </div>
    `;

    container.querySelector('#copy-doc-create').onclick = () => copyText(curlCreate);
    container.querySelector('#copy-doc-msg').onclick = () => copyText(curlMsg);
    container.querySelector('#copy-doc-hmac').onclick = () => copyText(nodeHmac);
  }

  // ---------- Tab: Settings ----------
  function renderSettings(container) {
    container.innerHTML = `
      <div class="card" style="max-width:520px;">
        <div class="card-title" style="margin-bottom:16px;">Alterar Senha do Administrador</div>
        <form id="pw-form" class="form-stack">
          <div class="field">
            <label>Senha atual</label>
            <input name="currentPassword" type="password" required />
          </div>
          <div class="field">
            <label>Nova senha (mín. 8 caracteres)</label>
            <input name="newPassword" type="password" minlength="8" required />
          </div>
          <div id="pw-msg" class="hidden"></div>
          <button type="submit" class="btn btn-primary">Atualizar senha</button>
        </form>
      </div>
    `;

    document.getElementById('pw-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const msgEl = document.getElementById('pw-msg');
      try {
        await api('/auth/change-password', {
          method: 'POST',
          body: {
            currentPassword: String(fd.get('currentPassword')),
            newPassword: String(fd.get('newPassword')),
          },
        });
        msgEl.className = 'alert alert-success';
        msgEl.textContent = 'Senha atualizada com sucesso!';
        e.target.reset();
        toast('Senha atualizada!', 'success');
      } catch (err) {
        msgEl.className = 'alert alert-error';
        msgEl.textContent = err.message;
      }
    };
  }

  // ---------- Wire Global Events ----------
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;
    const errEl = document.getElementById('login-error');
    const btn = document.getElementById('login-submit');
    errEl.classList.add('hidden');
    btn.disabled = true;

    try {
      const data = await api('/auth/login', { method: 'POST', body: { email, password } });
      state.token = data.token;
      localStorage.setItem(TOKEN_KEY, data.token);
      await initSession();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('logout-btn').addEventListener('click', logout);
  document.getElementById('refresh-btn').addEventListener('click', () => loadTab(state.currentTab));
  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });
  document.getElementById('menu-toggle').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => loadTab(btn.dataset.tab));
  });

  initSession();
})();
