import { useEffect, useRef, useState } from 'react';

export default function ScrollReveal({ children, className = '', delay = 0 }) {
  const ref = useRef(null); const [shown, setShown] = useState(false);
  useEffect(() => {
    const node = ref.current; if (!node) return undefined;
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) { setShown(true); observer.disconnect(); } }, { threshold: 0.14 });
    observer.observe(node); return () => observer.disconnect();
  }, []);
  return <div ref={ref} className={`scroll-reveal ${shown ? 'is-visible' : ''} ${className}`} style={{ '--reveal-delay': `${delay}ms` }}>{children}</div>;
}
