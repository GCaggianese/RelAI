import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    proxy: {
      '/session': 'http://localhost:8000',
    },
  },
})
