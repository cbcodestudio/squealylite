import { mount } from 'svelte'
import App from './App.svelte'
import './app.css'

document.documentElement.dataset.platform = navigator.platform.toLowerCase().startsWith('linux') ? 'linux' : 'other'

mount(App, { target: document.getElementById('app')! })
