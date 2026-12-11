import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type NotificationsModule = typeof import('./notifications.js');

/** Stand-in for the `Notification` constructor that records each instance. */
class RecordingNotification {
  static permission: NotificationPermission = 'granted';
  static instances: RecordingNotification[] = [];
  onclick: (() => void) | null = null;
  close = vi.fn();
  readonly title: string;
  readonly options?: NotificationOptions;
  constructor(title: string, options?: NotificationOptions) {
    this.title = title;
    this.options = options;
    RecordingNotification.instances.push(this);
  }
}

/** A fake `navigator.serviceWorker` whose registration records `showNotification` calls. */
function fakeServiceWorker({ registers = true, shows = true } = {}) {
  const registration = {
    showNotification: vi.fn(async () => {
      if (!shows) throw new TypeError('No notification permission has been granted for this origin.');
    }),
  };
  const container = {
    register: vi.fn(async () => {
      if (!registers) throw new TypeError('Failed to register a ServiceWorker.');
      return registration;
    }),
    ready: Promise.resolve(registration),
  };
  return { container, registration };
}

function installServiceWorker(container: object): void {
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
}

/** Let settled promises run their callbacks, so a negative assertion isn't premature. */
async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

let lib: NotificationsModule;

beforeEach(async () => {
  RecordingNotification.permission = 'granted';
  RecordingNotification.instances = [];
  vi.stubGlobal('Notification', RecordingNotification);
  // The worker registration is module state: start every test without one.
  vi.resetModules();
  lib = await import('./notifications.js');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

describe('showNotification', () => {
  it('shows a page notification straight away when no worker has been registered', () => {
    lib.showNotification('Agenda advanced', { body: 'Now discussing: Opening', tag: 'm:agenda-advanced:a' });

    expect(RecordingNotification.instances).toHaveLength(1);
    expect(RecordingNotification.instances[0].title).toBe('Agenda advanced');
    expect(RecordingNotification.instances[0].options).toEqual({
      body: 'Now discussing: Opening',
      tag: 'm:agenda-advanced:a',
    });
  });

  it('focuses the tab and closes a page notification when it is clicked', () => {
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    lib.showNotification('Agenda advanced');

    const [notification] = RecordingNotification.instances;
    notification.onclick?.();

    expect(focus).toHaveBeenCalled();
    expect(notification.close).toHaveBeenCalled();
  });

  it('shows notifications through the registered worker', async () => {
    const { container, registration } = fakeServiceWorker();
    installServiceWorker(container);
    lib.registerNotificationWorker();

    const options = { body: 'Now discussing: Opening', tag: 'm:agenda-advanced:a', data: { url: '/meeting/m' } };
    lib.showNotification('Agenda advanced', options);

    await vi.waitFor(() => expect(registration.showNotification).toHaveBeenCalledWith('Agenda advanced', options));
    expect(container.register).toHaveBeenCalledWith('/sw.js');
    expect(RecordingNotification.instances).toHaveLength(0);
  });

  it('falls back to a page notification when the worker fails to register', async () => {
    const { container, registration } = fakeServiceWorker({ registers: false });
    installServiceWorker(container);
    lib.registerNotificationWorker();

    lib.showNotification('Agenda advanced');

    await vi.waitFor(() => expect(RecordingNotification.instances).toHaveLength(1));
    expect(registration.showNotification).not.toHaveBeenCalled();
  });

  it('falls back to a page notification when the worker refuses to show it', async () => {
    const { container, registration } = fakeServiceWorker({ shows: false });
    installServiceWorker(container);
    lib.registerNotificationWorker();

    lib.showNotification('Agenda advanced');

    await vi.waitFor(() => expect(RecordingNotification.instances).toHaveLength(1));
    expect(registration.showNotification).toHaveBeenCalled();
  });

  it('shows nothing, through either path, without permission', async () => {
    RecordingNotification.permission = 'default';
    lib.showNotification('Agenda advanced');
    expect(RecordingNotification.instances).toHaveLength(0);

    const { container, registration } = fakeServiceWorker();
    installServiceWorker(container);
    lib.registerNotificationWorker();
    lib.showNotification('Agenda advanced');
    await flushPromises();

    expect(registration.showNotification).not.toHaveBeenCalled();
    expect(RecordingNotification.instances).toHaveLength(0);
  });
});

describe('registerNotificationWorker', () => {
  it('does nothing where service workers are unavailable', () => {
    expect('serviceWorker' in navigator).toBe(false);
    lib.registerNotificationWorker();

    // Still the synchronous page-notification path.
    lib.showNotification('Agenda advanced');
    expect(RecordingNotification.instances).toHaveLength(1);
  });

  it('registers the worker only once', () => {
    const { container } = fakeServiceWorker();
    installServiceWorker(container);

    lib.registerNotificationWorker();
    lib.registerNotificationWorker();

    expect(container.register).toHaveBeenCalledTimes(1);
  });
});
