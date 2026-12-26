(() => {
  const form = document.getElementById('login-form');
  const input = document.getElementById('access-key');
  const toggleBtn = document.getElementById('toggle-visibility');
  const submitBtn = document.getElementById('submit-btn');
  const errorEl = document.getElementById('error-msg');

  if (!form || !input || !toggleBtn || !submitBtn || !errorEl) return;

  let submitting = false;

  toggleBtn.addEventListener('click', () => {
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    toggleBtn.textContent = showing ? 'Show' : 'Hide';
    toggleBtn.setAttribute('aria-label', showing ? 'Show access key' : 'Hide access key');
    toggleBtn.setAttribute('aria-pressed', showing ? 'false' : 'true');
  });

  function setLoading(loading) {
    submitting = loading;
    submitBtn.disabled = loading;
    submitBtn.textContent = loading ? 'Signing in...' : 'Sign In';
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;

    const key = input.value.trim();
    if (!key) {
      errorEl.textContent = 'Please enter your access key.';
      input.focus();
      return;
    }

    errorEl.textContent = '';
    setLoading(true);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ key }),
      });

      if (!res.ok) {
        if (res.status === 401) {
          errorEl.textContent = 'Invalid access key. Please try again.';
        } else if (res.status === 429) {
          errorEl.textContent = 'Too many sign-in attempts. Please wait a minute and try again.';
        } else if (res.status >= 500) {
          errorEl.textContent = 'Server error. Please try again shortly.';
        } else {
          let detail = 'Sign-in failed. Please try again.';
          try {
            const body = await res.json();
            if (body && typeof body.error === 'string' && body.error.trim()) {
              detail = body.error.trim();
            }
          } catch {
            // Use fallback message.
          }
          errorEl.textContent = detail;
        }
        setLoading(false);
        return;
      }

      // Verify the session cookie actually persisted (catches Secure cookies blocked on plain HTTP).
      const verifyRes = await fetch('/api/auth/verify', { credentials: 'include' });
      if (!verifyRes.ok) {
        errorEl.textContent =
          'Session cookie was not accepted by your browser. Ensure you are using HTTPS and cookies are enabled.';
        setLoading(false);
        return;
      }

      window.location.replace('/');
    } catch {
      errorEl.textContent = 'Connection error. Check your network and try again.';
      setLoading(false);
    }
  });
})();
