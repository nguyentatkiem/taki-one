import { useSyncExternalStore } from 'react';

/** True khi app nằm trong khung TAKI ONE; cờ do script nội tuyến trong index.html đặt trước lần vẽ đầu. */
export const isTakiEmbed = () => typeof document !== 'undefined' && document.documentElement.dataset.takiEmbed === '1';
export const useTakiEmbed = () => useSyncExternalStore(() => () => {}, isTakiEmbed, () => false);
