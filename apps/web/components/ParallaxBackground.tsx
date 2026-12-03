/**
 * Dotted parallax background. The page sets --parallax-x / --parallax-y on an
 * ancestor (in an animation frame), so mouse movement never re-renders React.
 */
export default function ParallaxBackground() {
  return (
    <div className="absolute inset-0 z-0 pointer-events-none overflow-hidden" aria-hidden="true">
      <div
        className="absolute inset-[-50px] bg-[radial-gradient(rgba(59,130,246,0.8)_1px,transparent_1px)] [background-size:20px_20px] blur-[2px] opacity-30 transition-transform duration-75 ease-out pointer-events-none"
        style={{ transform: 'translate(calc(var(--parallax-x, 0px) * 0.5), calc(var(--parallax-y, 0px) * 0.5))' }}
      ></div>
      <div
        className="absolute inset-[-50px] bg-[radial-gradient(#4a4a4a_1px,transparent_1px)] [background-size:20px_20px] opacity-70 transition-transform duration-75 ease-out pointer-events-none"
        style={{ transform: 'translate(var(--parallax-x, 0px), var(--parallax-y, 0px))' }}
      ></div>
      <div className="absolute top-[-10%] left-1/2 -translate-x-1/2 w-[800px] h-[400px] bg-blue-600/15 blur-[120px] rounded-full pointer-events-none"></div>
    </div>
  );
}
