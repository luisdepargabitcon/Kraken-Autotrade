const capacitor = globalThis.window?.Capacitor;
const isNative = capacitor?.isNativePlatform?.() ?? false;
const plugin = isNative ? capacitor.registerPlugin?.('OrionSecurity') ?? capacitor.Plugins?.OrionSecurity : null;

export const nativeSecurity = isNative ? {
  locked: true,
  session: null,
  publicKey: null,
  async initialize() {
    if (!plugin) throw new Error('La protección Android no está disponible. No se enviarán credenciales.');
    await unlock();
    const previousKey = localStorage.getItem('orion.deviceKey');
    const legacy = previousKey ? JSON.parse(previousKey) : null;
    const key = await plugin.ensureKey(legacy ? { legacy: legacy.privateJwk ?? legacy } : {});
    if (!key.nonExportable || !key.publicKey) throw new Error('No se confirmó el almacenamiento seguro de la clave.');
    if (legacy) {
      const source = legacy.publicJwk ?? legacy;
      const publicKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: source.x, y: source.y }, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
      const expected = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('spki', publicKey))));
      if (key.publicKey !== expected) throw new Error('La clave segura no coincide con el vínculo existente. Se conservan los datos anteriores.');
    }
    this.publicKey = key.publicKey;
    const stored = await plugin.readSession();
    const previousSession = localStorage.getItem('orion.session');
    if (!stored.value && previousSession) {
      JSON.parse(previousSession);
      await plugin.writeSession({ value: previousSession });
      const verified = await plugin.readSession();
      if (verified.value !== previousSession) throw new Error('No se confirmó la conservación de la sesión existente.');
      this.session = JSON.parse(verified.value);
    } else this.session = stored.value ? JSON.parse(stored.value) : null;
    if (legacy) localStorage.removeItem('orion.deviceKey');
    if (previousSession) localStorage.removeItem('orion.session');
    await plugin.addListener('locked', () => {
      this.locked = true;
      this.session = null;
      document.body.style.visibility = 'hidden';
      const resume = async () => {
        if (document.visibilityState === 'hidden') return;
        document.removeEventListener('visibilitychange', resume);
        await unlock();
        location.reload();
      };
      if (document.visibilityState === 'hidden') document.addEventListener('visibilitychange', resume);
      else resume().catch(showFailure);
    });
  },
  async saveSession(value) {
    if (this.locked) throw new Error('Desbloquea ORIÓN para conservar la sesión.');
    const text = JSON.stringify(value);
    await plugin.writeSession({ value: text });
    const verified = await plugin.readSession();
    if (verified.value !== text) throw new Error('No se confirmó la persistencia de la sesión.');
    this.session = value;
  },
  async clearSession() {
    await plugin.clearSession();
    this.session = null;
  },
  async sign(nonce) {
    if (this.locked) throw new Error('Desbloquea ORIÓN para autenticarte.');
    const result = await plugin.sign({ nonce });
    if (atob(result.signature || '').length !== 64) throw new Error('Firma Android no válida.');
    return result.signature;
  },
} : null;

const LOCK_CSS = `
#orion-security-lock{position:fixed;inset:0;z-index:2147483647;visibility:visible;
  display:flex;flex-direction:column;align-items:center;justify-content:center;
  background:linear-gradient(180deg,#0b1020 0%,#090d18 100%);color:#eef2ff;
  padding:calc(24px + env(safe-area-inset-top)) 24px calc(24px + env(safe-area-inset-bottom));
  font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-sizing:border-box}
#orion-security-lock .lock-card{width:100%;max-width:360px;display:flex;flex-direction:column;gap:16px}
#orion-security-lock .lock-brand{display:flex;flex-direction:column;gap:6px;text-align:center;margin-bottom:4px}
#orion-security-lock .lock-mark{width:56px;height:56px;margin:0 auto;border-radius:16px;
  background:linear-gradient(135deg,#3b82f6,#06b6d4);display:flex;align-items:center;justify-content:center;
  font-size:26px;font-weight:700;color:#fff}
#orion-security-lock h1{margin:0;font-size:22px;font-weight:650;text-align:center}
#orion-security-lock .lock-note{margin:0;font-size:14px;line-height:1.5;color:#9aa8c7;text-align:center}
#orion-security-lock input[type=password]{width:100%;box-sizing:border-box;min-height:52px;font-size:20px;
  letter-spacing:6px;text-align:center;border-radius:14px;border:1px solid #2a3550;
  background:#111a2e;color:#eef2ff;padding:12px}
#orion-security-lock input[type=password]:focus{outline:none;border-color:#3b82f6}
#orion-security-lock .lock-btn{width:100%;min-height:52px;font-size:17px;font-weight:600;border:0;
  border-radius:14px;padding:12px;background:#2563eb;color:#fff}
#orion-security-lock .lock-btn:disabled{opacity:.55}
#orion-security-lock .lock-btn.secondary{background:#1a2440;color:#c7d2ee}
#orion-security-lock .lock-check{display:flex;align-items:center;gap:10px;font-size:14px;color:#c7d2ee;
  min-height:44px}
#orion-security-lock .lock-check input{width:22px;height:22px;flex:none}
#orion-security-lock .lock-error{margin:0;font-size:14px;color:#fb8a8a;text-align:center;min-height:20px}
#orion-security-lock .lock-wait{margin:0;font-size:13px;color:#9aa8c7;text-align:center}
`;

let lockCssInjected = false;
function injectLockCss() {
  if (lockCssInjected) return;
  lockCssInjected = true;
  const style = document.createElement('style');
  style.id = 'orion-lock-css';
  style.textContent = LOCK_CSS;
  document.head.append(style);
}

// Desbloqueo: biometría automática primero si está activada; PIN inmediato si
// falla, se cancela o no está disponible. PIN local de 6 a 12 cifras, una sola
// alta con confirmación. Sesión, clave y vínculo existentes se conservan.
async function unlock() {
  const status = await plugin.state();
  if (status.unlocked) { nativeSecurity.locked = false; return; }
  injectLockCss();
  await new Promise(resolve => {
    const overlay = document.createElement('section');
    overlay.id = 'orion-security-lock';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    const card = document.createElement('form');
    card.className = 'lock-card';
    const brand = document.createElement('div');
    brand.className = 'lock-brand';
    const mark = document.createElement('div');
    mark.className = 'lock-mark';
    mark.textContent = 'Ω';
    brand.append(mark);
    const title = document.createElement('h1');
    title.textContent = status.hasPin ? 'Desbloquear ORIÓN' : 'Protege tu vínculo ORIÓN';
    const note = document.createElement('p');
    note.className = 'lock-note';
    note.textContent = status.hasPin
      ? 'Introduce tu PIN local. El código personal de vinculación no es tu PIN.'
      : 'Elige un PIN local de 6 a 12 cifras. Tu clave, tu sesión y tu vínculo actuales se conservarán.';
    const pin = document.createElement('input');
    pin.type = 'password'; pin.inputMode = 'numeric'; pin.autocomplete = 'off';
    pin.minLength = 6; pin.maxLength = 12; pin.required = true;
    pin.setAttribute('aria-label', 'PIN local de ORIÓN');
    pin.placeholder = 'PIN';
    const confirm = document.createElement('input');
    confirm.type = 'password'; confirm.inputMode = 'numeric'; confirm.autocomplete = 'off';
    confirm.minLength = 6; confirm.maxLength = 12; confirm.required = true;
    confirm.setAttribute('aria-label', 'Repetir PIN local');
    confirm.placeholder = 'Repite el PIN';
    const error = document.createElement('p');
    error.className = 'lock-error';
    error.setAttribute('role', 'alert');
    const wait = document.createElement('p');
    wait.className = 'lock-wait';
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'lock-btn';
    submit.textContent = status.hasPin ? 'Desbloquear' : 'Guardar PIN y continuar';

    const finish = () => {
      nativeSecurity.locked = false;
      pin.value = ''; confirm.value = '';
      document.body.style.visibility = 'visible';
      overlay.remove();
      resolve();
    };

    // ── Biometría primero, una vez por pantalla (sin bucles de reintento)
    let biometricTried = false;
    const tryBiometric = async () => {
      if (biometricTried || !status.hasPin || !status.biometricEnabled) return;
      biometricTried = true;
      wait.textContent = 'Confirma tu identidad…';
      try { await plugin.unlockBiometric(); wait.textContent = ''; finish(); }
      catch {
        wait.textContent = '';
        error.textContent = 'No se confirmó la biometría. Puedes utilizar tu PIN.';
        pin.focus();
      }
    };

    card.addEventListener('submit', async event => {
      event.preventDefault();
      submit.disabled = true;
      error.textContent = '';
      try {
        if (!/^[0-9]{6,12}$/.test(pin.value)) throw new Error('El PIN debe tener entre 6 y 12 cifras.');
        if (!status.hasPin && pin.value !== confirm.value) throw new Error('Los dos PIN no coinciden.');
        if (status.hasPin) await plugin.unlockPin({ pin: pin.value });
        else {
          await plugin.setupPin({ pin: pin.value });
          await plugin.setBiometric({ enabled: biometricConsent.checked });
        }
        finish();
      } catch (e) {
        error.textContent = String(e.message || 'No se pudo desbloquear ORIÓN.');
        pin.value = ''; confirm.value = '';
        const fresh = await plugin.state().catch(() => null);
        if (fresh?.retryAfter > 0) wait.textContent = `Demasiados intentos. Espera ${Math.ceil(fresh.retryAfter / 60000)} min.`;
      } finally { submit.disabled = false; }
    });

    card.append(brand, title, note, pin);
    if (!status.hasPin) card.append(confirm);
    card.append(error, wait, submit);
    const biometricConsent = document.createElement('input');
    biometricConsent.type = 'checkbox';
    biometricConsent.id = 'orion-lock-biometric';
    if (!status.hasPin) {
      const label = document.createElement('label');
      label.className = 'lock-check';
      label.append(biometricConsent, document.createTextNode('Desbloquear con biometría a partir de ahora'));
      card.append(label);
    } else if (status.biometricEnabled) {
      const alt = document.createElement('button');
      alt.type = 'button';
      alt.className = 'lock-btn secondary';
      alt.textContent = 'Usar biometría';
      alt.addEventListener('click', tryBiometric);
      card.append(alt);
    }
    overlay.append(card);
    document.body.append(overlay);

    if (status.retryAfter > 0) wait.textContent = `Demasiados intentos. Espera ${Math.ceil(status.retryAfter / 60000)} min.`;
    // Biometría automática al abrir; PIN queda visible como alternativa inmediata.
    if (status.hasPin && status.biometricEnabled) tryBiometric();
    else pin.focus();
  });
}

export function showFailure(error) {
  const overlay = document.createElement('section');
  Object.assign(overlay.style, { position: 'fixed', inset: '0', visibility: 'visible', zIndex: '2147483647', padding: '40px', background: '#090d18', color: '#eef2ff' });
  overlay.textContent = 'ORIÓN permanece bloqueada. ' + String(error?.message || error || 'No se pudo abrir el almacenamiento seguro. Se conservan tus datos.');
  document.body.append(overlay);
}
