/** 网页入口：挂载根组件并引入全局样式。 */
import { createApp } from 'vue';
import App from './App.vue';
import './style.css';

createApp(App).mount('#app');
