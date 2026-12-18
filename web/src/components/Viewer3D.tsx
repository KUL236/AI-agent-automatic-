import { useEffect, useRef, useState } from "react";
import { Loader2, RotateCw, X } from "lucide-react";
import { supabase } from "../lib/supabase";
import type { FileRow } from "../lib/types";
import { extOf } from "../lib/util";

/** Free 3D viewer (three.js, MIT): drag to turn, pinch or scroll to zoom. Opens .glb / .gltf (embedded) / .stl / .obj files from your File Manager. */
export default function Viewer3D({ file, onClose }: { file: FileRow; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [info, setInfo] = useState("");
  const [spin, setSpin] = useState(true);
  const spinRef = useRef(true); spinRef.current = spin;

  useEffect(() => {
    let dead = false; let cleanup = () => {};
    (async () => {
      try {
        const signed = await supabase.storage.from("user-files").createSignedUrl(file.storage_path, 300);
        if (signed.error || !signed.data) throw new Error(signed.error?.message ?? "Could not open the file.");
        const buf = await (await fetch(signed.data.signedUrl)).arrayBuffer();
        if (dead || !host.current) return;
        const THREE = await import("three");
        const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
        const ext = extOf(file.name);
        let object: import("three").Object3D;
        if (ext === "glb" || ext === "gltf") {
          const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
          const gltf = await new Promise<any>((res, rej) => new GLTFLoader().parse(ext === "gltf" ? new TextDecoder().decode(buf) : buf, "", res, rej));
          object = gltf.scene;
        } else if (ext === "stl") {
          const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
          const geo = new STLLoader().parse(buf); geo.computeVertexNormals();
          object = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x9aa7b5, roughness: 0.55, metalness: 0.1 }));
        } else if (ext === "obj") {
          const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
          object = new OBJLoader().parse(new TextDecoder().decode(buf));
          object.traverse((o: any) => { if (o.isMesh && !o.material?.map) o.material = new THREE.MeshStandardMaterial({ color: 0x9aa7b5, roughness: 0.55 }); });
        } else throw new Error("The viewer opens .glb, .gltf, .stl and .obj files.");
        if (dead || !host.current) return;

        const el = host.current;
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100000);
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        el.appendChild(renderer.domElement);
        renderer.domElement.style.touchAction = "none";
        scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.1));
        const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(3, 6, 4); scene.add(sun);
        scene.add(object);
        const box = new THREE.Box3().setFromObject(object);
        const size = box.getSize(new THREE.Vector3()); const center = box.getCenter(new THREE.Vector3());
        object.position.sub(center);
        const radius = Math.max(size.x, size.y, size.z) || 1;
        camera.position.set(radius * 1.4, radius * 0.9, radius * 1.6); camera.near = radius / 100; camera.far = radius * 100; camera.updateProjectionMatrix();
        const grid = new THREE.GridHelper(radius * 3, 20, 0x888888, 0x444444); grid.position.y = -size.y / 2; scene.add(grid);
        const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true; controls.autoRotate = true; controls.autoRotateSpeed = 1.5;
        let tris = 0; object.traverse((o: any) => { if (o.isMesh) { const g = o.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3; } });
        setInfo(`${Math.round(tris).toLocaleString()} triangles · ${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)}`);

        const resize = () => { const w = el.clientWidth, h = el.clientHeight; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); };
        const ro = new ResizeObserver(resize); ro.observe(el); resize();
        let raf = 0;
        const loop = () => { controls.autoRotate = spinRef.current; controls.update(); renderer.render(scene, camera); raf = requestAnimationFrame(loop); };
        loop(); setState("ready");
        cleanup = () => {
          cancelAnimationFrame(raf); ro.disconnect(); controls.dispose();
          scene.traverse((o: any) => { o.geometry?.dispose?.(); const m = o.material; (Array.isArray(m) ? m : m ? [m] : []).forEach((x: any) => { x.map?.dispose?.(); x.dispose?.(); }); });
          renderer.dispose(); renderer.domElement.remove();
        };
      } catch (e) { if (!dead) { setState("error"); setInfo(e instanceof Error ? e.message : "Could not show this model."); } }
    })();
    return () => { dead = true; cleanup(); };
  }, [file]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3" role="dialog" aria-modal="true" aria-label={`3D view of ${file.name}`}>
      <div className="card flex h-[86dvh] w-full max-w-3xl flex-col overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-3"><p className="min-w-0 flex-1 truncate font-semibold">{file.name}</p>
          <button className="btn btn-sm btn-icon" aria-label={spin ? "Stop turning" : "Turn automatically"} onClick={() => setSpin((v) => !v)}><RotateCw size={15} /></button>
          <button className="btn btn-sm btn-icon" aria-label="Close" onClick={onClose}><X size={16} /></button></div>
        <div ref={host} className="relative min-h-0 flex-1" style={{ background: "var(--raised)" }}>
          {state === "loading" && <div className="absolute inset-0 flex items-center justify-center"><Loader2 className="animate-spin" /></div>}
          {state === "error" && <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm" style={{ color: "var(--err)" }}>{info}</p>}
        </div>
        <p className="faint px-4 py-2 text-xs">{state === "ready" ? `${info} · ungli se ghumao, do ungli se zoom` : "Loading…"}</p>
      </div>
    </div>
  );
}
