module.exports = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: { extend: {
    fontFamily: { display: ['"Inter"', 'system-ui', 'sans-serif'] },
    keyframes: {
      pop: { '0%': { transform: 'scale(0.4)', opacity: 0 }, '70%': { transform: 'scale(1.12)', opacity: 1 }, '100%': { transform: 'scale(1)' } },
      shake: { '0%,100%': { transform: 'translateX(0)' }, '20%,60%': { transform: 'translateX(-14px)' }, '40%,80%': { transform: 'translateX(14px)' } },
      flash: { '0%': { opacity: 0.55 }, '100%': { opacity: 0 } },
    },
    animation: { pop: 'pop 260ms cubic-bezier(.2,.9,.3,1.3)', shake: 'shake 380ms ease-in-out', flash: 'flash 450ms ease-out forwards' },
  } },
  plugins: [],
};
