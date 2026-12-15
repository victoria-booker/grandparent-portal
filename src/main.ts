import { createApp } from 'vue';
import Access from './Access.vue';
import './home.css';

createApp(Access).mount('#app');

if ('serviceWorker' in navigator) {
  const base = import.meta.env.BASE_URL;
  navigator.serviceWorker.register(`${base}sw.js`).catch(() => {});
}
