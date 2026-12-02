module.exports = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: { extend: {
    keyframes: {
      fade: { '0%': { opacity: 0 }, '100%': { opacity: 1 } },
      shake: { '0%,100%': { transform: 'translateX(0)' }, '25%,75%': { transform: 'translateX(-5px)' }, '50%': { transform: 'translateX(5px)' } },
      flash: { '0%': { opacity: 0.16 }, '100%': { opacity: 0 } },
    },
    animation: { fade: 'fade 180ms ease-out', shake: 'shake 260ms ease-in-out', flash: 'flash 400ms ease-out forwards' },
  } },
  plugins: [],
};
