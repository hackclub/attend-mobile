import * as Updates from 'expo-updates';

function updateLabel(): string {
  if (__DEV__) {
    return 'development';
  }
  if (Updates.isEmbeddedLaunch || !Updates.updateId) {
    return 'embedded build';
  }
  const shortId = Updates.updateId.split('-')[0];
  if (!Updates.createdAt) {
    return `update ${shortId}`;
  }
  const date = Updates.createdAt.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  });
  const time = Updates.createdAt.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `update ${shortId} · ${date} ${time}`;
}

/** "1.0.0 · embedded build", for the Account sheet's Version row. */
export function appVersionLabel(): string {
  return `${Updates.runtimeVersion ?? '?'} · ${updateLabel()}`;
}
