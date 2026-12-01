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

async function unlock() {
  const status = await plugin.state();
  if (status.unlocked) { nativeSecurity.locked = false; return; }
  await new Promise(resolve => {
    const overlay = document.createElement('section');
    overlay.id = 'orion-security-lock';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    Object.assign(overlay.style, { position: 'fixed', inset: '0', visibility: 'visible', zIndex: '2147483647', background: '#090d18', color: '#eef2ff', display: 'grid', placeItems: 'center', padding: '28px', paddingTop: 'max(28px, env(safe-area-inset-top))' });
    const form = document.createElement('form');
    Object.assign(form.style, { width: '100%', maxWidth: '340px', display: 'grid', gap: '16px' });
    const title = document.createElement('h1');
    title.textContent = status.hasPin ? 'Desbloquear ORIÓN' : 'Protege tu vínculo ORIÓN';
    const note = document.createElement('p');
    note.textContent = status.hasPin ? 'Introduce tu PIN local. El código personal de vinculación no es tu PIN.' : 'Elige un PIN local de 6 a 12 cifras. Tu clave y tu vínculo actuales se conservarán.';
    const pin = document.createElement('input');
    pin.type = 'password'; pin.inputMode = 'numeric'; pin.autocomplete = 'off'; pin.minLength = 6; pin.maxLength = 12; pin.required = true;
    pin.setAttribute('aria-label', 'PIN local de ORIÓN');
    const confirm = document.createElement('input');
    confirm.type = 'password'; confirm.inputMode = 'numeric'; confirm.autocomplete = 'off'; confirm.minLength = 6; confirm.maxLength = 12;
    confirm.setAttribute('aria-label', 'Repetir PIN local');
    const biometricConsent = document.createElement('input');
    biometricConsent.type = 'checkbox';
    const error = document.createElement('p');
    error.setAttribute('role', 'alert');
    const submit = document.createElement('button');
    submit.type = 'submit'; submit.textContent = status.hasPin ? 'Desbloquear' : 'Guardar PIN y continuar';
    for (const element of [pin, confirm, submit]) Object.assign(element.style, { minHeight: '48px', fontSize: '18px', borderRadius: '12px', padding: '12px' });
    form.append(title, note, pin);
    if (!status.hasPin) { confirm.required = true; form.append(confirm); }
    form.append(error, submit);
    const finish = () => { nativeSecurity.locked = false; pin.value = ''; confirm.value = ''; document.body.style.visibility = 'visible'; overlay.remove(); resolve(); };
    form.addEventListener('submit', async event => {
      event.preventDefault();
      submit.disabled = true;
      try {
        if (!/^[0-9]{6,12}$/.test(pin.value)) throw new Error('El PIN debe tener entre 6 y 12 cifras.');
        if (!status.hasPin && pin.value !== confirm.value) throw new Error('Los dos PIN no coinciden.');
        if (status.hasPin) await plugin.unlockPin({ pin: pin.value });
        else {
          await plugin.setupPin({ pin: pin.value });
          await plugin.setBiometric({ enabled: biometricConsent.checked });
        }
        finish();
      } catch (e) { error.textContent = String(e.message || 'No se pudo desbloquear ORIÓN.'); pin.value = ''; confirm.value = ''; }
      finally { submit.disabled = false; }
    });
    if (status.hasPin && status.biometricEnabled) {
      const biometric = document.createElement('button');
      biometric.type = 'button'; biometric.textContent = 'Usar biometría';
      biometric.addEventListener('click', async () => {
        biometric.disabled = true;
        try { await plugin.unlockBiometric(); finish(); }
        catch { error.textContent = 'No se confirmó la biometría. Puedes utilizar tu PIN.'; }
        finally { biometric.disabled = false; }
      });
      form.append(biometric);
    }
    if (!status.hasPin) {
      const label = document.createElement('label');
      label.append(biometricConsent, document.createTextNode(' Permitir biometría después de configurar el PIN'));
      form.append(label);
    }
    overlay.append(form);
    document.body.append(overlay);
    pin.focus();
  });
}

export function showFailure(error) {
  const overlay = document.createElement('section');
  Object.assign(overlay.style, { position: 'fixed', inset: '0', visibility: 'visible', zIndex: '2147483647', padding: '40px', background: '#090d18', color: '#eef2ff' });
  overlay.textContent = 'ORIÓN permanece bloqueada. ' + String(error?.message || error || 'No se pudo abrir el almacenamiento seguro. Se conservan tus datos.');
  document.body.append(overlay);
}
