import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { RotateCw, Compass, MapPin, Eye } from 'lucide-react';

interface CityHub {
  id: string;
  name: string;
  country: string;
  lat: number;
  lng: number;
  opportunitiesCount: number;
  featuredRole: string;
}

const GLOBAL_HUBS: CityHub[] = [
  {
    id: 'munich',
    name: 'Munich',
    country: 'Germany',
    lat: 48.1351,
    lng: 11.582,
    opportunitiesCount: 14,
    featuredRole: 'Siemens Grid · EU Blue Card'
  },
  {
    id: 'zurich',
    name: 'Zurich',
    country: 'Switzerland',
    lat: 47.3769,
    lng: 8.5417,
    opportunitiesCount: 9,
    featuredRole: 'ETH Excellence Master’s (ESOP)'
  },
  {
    id: 'stockholm',
    name: 'Stockholm',
    country: 'Sweden',
    lat: 59.3293,
    lng: 18.0686,
    opportunitiesCount: 6,
    featuredRole: 'Nordic BioCompute Summer Labs'
  },
  {
    id: 'london',
    name: 'London & Oxford',
    country: 'United Kingdom',
    lat: 51.5074,
    lng: -0.1278,
    opportunitiesCount: 18,
    featuredRole: 'Oxford Net Zero Research Fellowship'
  },
  {
    id: 'montreal',
    name: 'Montreal',
    country: 'Canada',
    lat: 45.5017,
    lng: -73.5673,
    opportunitiesCount: 11,
    featuredRole: 'McGill Vanier Graduate Fellowship'
  },
  {
    id: 'boston',
    name: 'Boston',
    country: 'United States',
    lat: 42.3601,
    lng: -71.0589,
    opportunitiesCount: 12,
    featuredRole: 'Harvard CS50 OpenTrack Credential'
  },
  {
    id: 'tokyo',
    name: 'Tokyo',
    country: 'Japan',
    lat: 35.6762,
    lng: 139.6503,
    opportunitiesCount: 8,
    featuredRole: 'MEXT National Government Scholar'
  },
  {
    id: 'singapore',
    name: 'Singapore',
    country: 'Singapore',
    lat: 1.3521,
    lng: 103.8198,
    opportunitiesCount: 7,
    featuredRole: 'Asia-Pacific Monetary Lab'
  }
];

function latLngToVector3(lat: number, lng: number, radius: number): THREE.Vector3 {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lng + 180) * (Math.PI / 180);
  const x = -(radius * Math.sin(phi) * Math.cos(theta));
  const z = radius * Math.sin(phi) * Math.sin(theta);
  const y = radius * Math.cos(phi);
  return new THREE.Vector3(x, y, z);
}

interface ThreeGlobalGlobeProps {
  onSelectHub?: (hub: CityHub) => void;
  className?: string;
}

export function ThreeGlobalGlobe({ onSelectHub, className = '' }: ThreeGlobalGlobeProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [selectedHub, setSelectedHub] = useState<CityHub>(GLOBAL_HUBS[0]);
  const [isRotating, setIsRotating] = useState(true);
  const [isHovered, setIsHovered] = useState(false);

  // References to communicate with Three.js loop without re-instantiating scene
  const targetRotationRef = useRef<{ x: number; y: number }>({ x: 0.2, y: -0.6 });
  const isDraggingRef = useRef(false);
  const previousMousePositionRef = useRef({ x: 0, y: 0 });
  const isRotatingRef = useRef(true);

  isRotatingRef.current = isRotating;

  const handleHubSelect = useCallback(
    (hub: CityHub) => {
      setSelectedHub(hub);
      onSelectHub?.(hub);
      // Smoothly orient globe towards the chosen city coordinates
      const phi = (90 - hub.lat) * (Math.PI / 180);
      const theta = (hub.lng + 180) * (Math.PI / 180);
      targetRotationRef.current = {
        x: (phi - Math.PI / 2) * 0.75,
        y: -(theta - Math.PI / 2)
      };
    },
    [onSelectHub]
  );

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    // Detect software WebGL per Three.js guidelines
    const isSoftwareGl = (() => {
      try {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
        const gpu = String(gl.getParameter(param));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return false;
      }
    })();

    const width = container.clientWidth || 600;
    const height = container.clientHeight || 520;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 1000);
    camera.position.set(0, 0, 8.2);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      alpha: true,
      powerPreference: 'high-performance'
    });
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);

    const globeGroup = new THREE.Group();
    scene.add(globeGroup);

    const GLOBE_RADIUS = 2.85;

    // 1. Transparent Inner Core Sphere with Soft Gradient
    const coreGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 0.98, 48, 48);
    const coreMat = new THREE.MeshPhongMaterial({
      color: 0xf8fafc,
      emissive: 0x4f46e5,
      emissiveIntensity: 0.08,
      shininess: 40,
      transparent: true,
      opacity: 0.92
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    globeGroup.add(coreMesh);

    // 2. Graticule Lat/Long Coordinate Rings
    const ringMat = new THREE.LineBasicMaterial({
      color: 0x818cf8,
      transparent: true,
      opacity: 0.18
    });

    for (let lat = -60; lat <= 60; lat += 30) {
      const radiusAtLat = GLOBE_RADIUS * Math.cos((lat * Math.PI) / 180);
      const y = GLOBE_RADIUS * Math.sin((lat * Math.PI) / 180);
      const ringGeo = new THREE.BufferGeometry();
      const points: THREE.Vector3[] = [];
      for (let i = 0; i <= 64; i++) {
        const theta = (i / 64) * Math.PI * 2;
        points.push(new THREE.Vector3(Math.cos(theta) * radiusAtLat, y, Math.sin(theta) * radiusAtLat));
      }
      ringGeo.setFromPoints(points);
      const line = new THREE.Line(ringGeo, ringMat);
      globeGroup.add(line);
    }

    // Longitude Meridiens
    for (let lng = 0; lng < 180; lng += 45) {
      const rad = (lng * Math.PI) / 180;
      const ringGeo = new THREE.BufferGeometry();
      const points: THREE.Vector3[] = [];
      for (let i = 0; i <= 64; i++) {
        const theta = (i / 64) * Math.PI * 2;
        points.push(
          new THREE.Vector3(
            Math.cos(theta) * GLOBE_RADIUS * Math.cos(rad),
            Math.sin(theta) * GLOBE_RADIUS,
            Math.cos(theta) * GLOBE_RADIUS * Math.sin(rad)
          )
        );
      }
      ringGeo.setFromPoints(points);
      const line = new THREE.Line(ringGeo, ringMat);
      globeGroup.add(line);
    }

    // 3. Dense Coordinate Point Cloud (Digital Earth Texture)
    const DOT_COUNT = isSoftwareGl ? 1200 : 2800;
    const dotPositions = new Float32Array(DOT_COUNT * 3);
    const dotColors = new Float32Array(DOT_COUNT * 3);
    const baseColor = new THREE.Color(0x4f46e5);
    const highlightColor = new THREE.Color(0x0ea5e9);

    for (let i = 0; i < DOT_COUNT; i++) {
      // Golden spiral distribution for uniform sphere surface coverage
      const phi = Math.acos(1 - (2 * (i + 0.5)) / DOT_COUNT);
      const theta = Math.PI * (1 + Math.sqrt(5)) * i;

      const x = GLOBE_RADIUS * Math.sin(phi) * Math.cos(theta);
      const y = GLOBE_RADIUS * Math.cos(phi);
      const z = GLOBE_RADIUS * Math.sin(phi) * Math.sin(theta);

      dotPositions[i * 3] = x;
      dotPositions[i * 3 + 1] = y;
      dotPositions[i * 3 + 2] = z;

      const mixed = Math.random() > 0.65 ? highlightColor : baseColor;
      dotColors[i * 3] = mixed.r;
      dotColors[i * 3 + 1] = mixed.g;
      dotColors[i * 3 + 2] = mixed.b;
    }

    const dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute('position', new THREE.BufferAttribute(dotPositions, 3));
    dotGeo.setAttribute('color', new THREE.BufferAttribute(dotColors, 3));

    const dotMat = new THREE.PointsMaterial({
      size: 0.045,
      vertexColors: true,
      transparent: true,
      opacity: 0.75
    });
    const pointsMesh = new THREE.Points(dotGeo, dotMat);
    globeGroup.add(pointsMesh);

    // 4. Outer Glass Horizon Halo Atmosphere
    const haloGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.07, 32, 32);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0x4f46e5,
      transparent: true,
      opacity: 0.07,
      side: THREE.BackSide
    });
    const haloMesh = new THREE.Mesh(haloGeo, haloMat);
    globeGroup.add(haloMesh);

    // 5. Equatorial Tilted Planetary Orbital Ring
    const orbitRingGeo = new THREE.RingGeometry(GLOBE_RADIUS * 1.25, GLOBE_RADIUS * 1.28, 64);
    const orbitRingMat = new THREE.MeshBasicMaterial({
      color: 0x6366f1,
      transparent: true,
      opacity: 0.25,
      side: THREE.DoubleSide
    });
    const orbitRing = new THREE.Mesh(orbitRingGeo, orbitRingMat);
    orbitRing.rotation.x = Math.PI / 3;
    globeGroup.add(orbitRing);

    // 6. Hub Nodes & Animated Interactive Pins
    const hubMarkersGroup = new THREE.Group();
    globeGroup.add(hubMarkersGroup);

    const hubObjects: { hub: CityHub; mesh: THREE.Mesh; halo: THREE.Mesh }[] = [];

    GLOBAL_HUBS.forEach((hub) => {
      const pos = latLngToVector3(hub.lat, hub.lng, GLOBE_RADIUS);

      // Core glowing node
      const nodeGeo = new THREE.SphereGeometry(0.08, 16, 16);
      const nodeMat = new THREE.MeshBasicMaterial({ color: 0x4f46e5 });
      const nodeMesh = new THREE.Mesh(nodeGeo, nodeMat);
      nodeMesh.position.copy(pos);

      // Outer animated pulsating halo
      const haloNodeGeo = new THREE.SphereGeometry(0.14, 16, 16);
      const haloNodeMat = new THREE.MeshBasicMaterial({
        color: 0x0ea5e9,
        transparent: true,
        opacity: 0.45
      });
      const haloNodeMesh = new THREE.Mesh(haloNodeGeo, haloNodeMat);
      haloNodeMesh.position.copy(pos);

      // Perpendicular beacon needle
      const normal = pos.clone().normalize();
      const needleGeo = new THREE.CylinderGeometry(0.015, 0.015, 0.28, 8);
      const needleMat = new THREE.MeshBasicMaterial({
        color: 0x4f46e5,
        transparent: true,
        opacity: 0.8
      });
      const needleMesh = new THREE.Mesh(needleGeo, needleMat);
      needleMesh.position.copy(pos.clone().add(normal.clone().multiplyScalar(0.14)));
      needleMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);

      hubMarkersGroup.add(nodeMesh);
      hubMarkersGroup.add(haloNodeMesh);
      hubMarkersGroup.add(needleMesh);

      hubObjects.push({ hub, mesh: nodeMesh, halo: haloNodeMesh });
    });

    // 7. Opportunity Corridors (3D Bezier Arcs Connecting Global Cities)
    const hubPairs = [
      ['zurich', 'munich'],
      ['munich', 'london'],
      ['london', 'montreal'],
      ['montreal', 'boston'],
      ['stockholm', 'zurich'],
      ['london', 'singapore'],
      ['singapore', 'tokyo']
    ];

    const pulseParticles: { curve: THREE.QuadraticBezierCurve3; t: number; mesh: THREE.Mesh }[] = [];

    hubPairs.forEach(([idA, idB]) => {
      const hubA = GLOBAL_HUBS.find((h) => h.id === idA);
      const hubB = GLOBAL_HUBS.find((h) => h.id === idB);
      if (!hubA || !hubB) return;

      const pA = latLngToVector3(hubA.lat, hubA.lng, GLOBE_RADIUS);
      const pB = latLngToVector3(hubB.lat, hubB.lng, GLOBE_RADIUS);

      // Midpoint elevated above sphere to form a majestic flight corridor arch
      const mid = pA.clone().add(pB).multiplyScalar(0.5);
      const distance = pA.distanceTo(pB);
      const elevation = GLOBE_RADIUS + Math.min(1.4, Math.max(0.35, distance * 0.45));
      mid.normalize().multiplyScalar(elevation);

      const curve = new THREE.QuadraticBezierCurve3(pA, mid, pB);
      const points = curve.getPoints(40);
      const curveGeo = new THREE.BufferGeometry().setFromPoints(points);

      const curveMat = new THREE.LineBasicMaterial({
        color: 0x6366f1,
        transparent: true,
        opacity: 0.45
      });
      const curveLine = new THREE.Line(curveGeo, curveMat);
      globeGroup.add(curveLine);

      // Pulse spark traveling along corridor
      const pulseGeo = new THREE.SphereGeometry(0.045, 8, 8);
      const pulseMat = new THREE.MeshBasicMaterial({ color: 0x0ea5e9 });
      const pulseMesh = new THREE.Mesh(pulseGeo, pulseMat);
      globeGroup.add(pulseMesh);

      pulseParticles.push({
        curve,
        t: Math.random(),
        mesh: pulseMesh
      });
    });

    // 8. Lighting Rig
    const ambientLight = new THREE.AmbientLight(0xffffff, 1.2);
    scene.add(ambientLight);

    const dirLight1 = new THREE.DirectionalLight(0xffffff, 2.0);
    dirLight1.position.set(5, 4, 6);
    scene.add(dirLight1);

    const dirLight2 = new THREE.DirectionalLight(0x818cf8, 1.4);
    dirLight2.position.set(-6, -3, -4);
    scene.add(dirLight2);

    // Mouse Interaction Handlers (Silky Drag Rotation with Inertia)
    const onMouseDown = (e: MouseEvent) => {
      isDraggingRef.current = true;
      previousMousePositionRef.current = { x: e.clientX, y: e.clientY };
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!isDraggingRef.current) return;
      const deltaX = e.clientX - previousMousePositionRef.current.x;
      const deltaY = e.clientY - previousMousePositionRef.current.y;

      targetRotationRef.current.y += deltaX * 0.006;
      targetRotationRef.current.x += deltaY * 0.006;
      // Clamp vertical tilt
      targetRotationRef.current.x = Math.max(-0.9, Math.min(0.9, targetRotationRef.current.x));

      previousMousePositionRef.current = { x: e.clientX, y: e.clientY };
    };

    const onMouseUp = () => {
      isDraggingRef.current = false;
    };

    const domElement = renderer.domElement;
    domElement.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    // Touch support for mobile devices
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        isDraggingRef.current = true;
        previousMousePositionRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!isDraggingRef.current || e.touches.length !== 1) return;
      const deltaX = e.touches[0].clientX - previousMousePositionRef.current.x;
      const deltaY = e.touches[0].clientY - previousMousePositionRef.current.y;
      targetRotationRef.current.y += deltaX * 0.007;
      targetRotationRef.current.x += deltaY * 0.007;
      targetRotationRef.current.x = Math.max(-0.9, Math.min(0.9, targetRotationRef.current.x));
      previousMousePositionRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    };

    const onTouchEnd = () => {
      isDraggingRef.current = false;
    };

    domElement.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', onTouchEnd);

    // Responsive Resize Observer
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width: newW, height: newH } = entry.contentRect;
        if (newW > 0 && newH > 0) {
          camera.aspect = newW / newH;
          camera.updateProjectionMatrix();
          renderer.setSize(newW, newH);
        }
      }
    });
    resizeObserver.observe(container);

    // Animation Loop with Smooth Exponential Damping
    let animationFrameId = 0;
    let clock = new THREE.Clock();

    const animate = () => {
      animationFrameId = requestAnimationFrame(animate);
      const delta = clock.getDelta();
      const elapsedTime = clock.getElapsedTime();

      // Auto-rotation when not actively being dragged
      if (isRotatingRef.current && !isDraggingRef.current) {
        targetRotationRef.current.y += 0.0035;
      }

      // Smooth exponential damping interpolation
      globeGroup.rotation.y += (targetRotationRef.current.y - globeGroup.rotation.y) * 0.08;
      globeGroup.rotation.x += (targetRotationRef.current.x - globeGroup.rotation.x) * 0.08;

      // Pulse traveling packets along corridors
      pulseParticles.forEach((p, idx) => {
        p.t = (p.t + delta * 0.35 + idx * 0.001) % 1;
        const pt = p.curve.getPoint(p.t);
        p.mesh.position.copy(pt);
      });

      // Subtle breath on node halos
      const pulseScale = 1 + Math.sin(elapsedTime * 3) * 0.18;
      hubObjects.forEach((obj) => {
        obj.halo.scale.set(pulseScale, pulseScale, pulseScale);
      });

      // Slowly rotate equatorial ring
      orbitRing.rotation.z = elapsedTime * 0.08;

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(animationFrameId);
      resizeObserver.disconnect();
      domElement.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      domElement.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);

      // Clean disposal
      coreGeo.dispose();
      coreMat.dispose();
      dotGeo.dispose();
      dotMat.dispose();
      haloGeo.dispose();
      haloMat.dispose();
      orbitRingGeo.dispose();
      orbitRingMat.dispose();
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      className={`relative bg-gradient-to-br from-white via-indigo-50/30 to-sky-50/40 rounded-3xl border border-[#E5E7EB] shadow-[0_20px_50px_-20px_rgba(79,70,229,0.18)] overflow-hidden ${className}`}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {/* 3D WebGL Canvas Container */}
      <div
        ref={mountRef}
        className="w-full h-[420px] sm:h-[480px] lg:h-[520px] cursor-grab active:cursor-grabbing"
      />

      {/* Floating Spatial Spec Badge (Top Left) */}
      <div className="absolute top-4 left-4 z-10 pointer-events-none">
        <div className="bg-white/90 backdrop-blur-md border border-[#E5E7EB] rounded-xl px-3.5 py-2 shadow-xs flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[#16A34A]" />
          <span className="text-xs font-semibold text-[#111827]">Live 3D Opportunity Mesh</span>
          <span className="text-[10px] text-[#64748B] font-mono">8 Global Hubs</span>
        </div>
      </div>

      {/* Interactive Controls Overlay (Top Right) */}
      <div className="absolute top-4 right-4 z-10 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setIsRotating((prev) => !prev)}
          title={isRotating ? 'Pause Orbit' : 'Resume Orbit'}
          className={`p-2.5 rounded-xl border transition-all ${
            isRotating
              ? 'bg-white/90 text-[#4F46E5] border-indigo-200 shadow-xs'
              : 'bg-white/80 text-[#64748B] border-[#E5E7EB]'
          }`}
        >
          <RotateCw className={`w-3.5 h-3.5 ${isRotating ? 'animate-spin' : ''}`} style={{ animationDuration: '6s' }} />
        </button>
        <button
          type="button"
          onClick={() => {
            targetRotationRef.current = { x: 0.2, y: -0.6 };
            setSelectedHub(GLOBAL_HUBS[0]);
          }}
          title="Reset Camera Orientation"
          className="p-2.5 rounded-xl bg-white/90 border border-[#E5E7EB] text-[#64748B] hover:text-[#111827] shadow-xs"
        >
          <Compass className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Sleek Floating Hub Selection Dock (Bottom Center) */}
      <div className="absolute bottom-4 inset-x-4 z-10">
        <div className="bg-white/95 backdrop-blur-md border border-[#E5E7EB] rounded-2xl p-3.5 shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-[#4F46E5] shrink-0">
              <MapPin className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="text-xs font-bold text-[#111827] truncate">
                  {selectedHub.name}, {selectedHub.country}
                </p>
                <span className="font-mono tabular-nums text-[11px] font-semibold text-[#4F46E5] bg-indigo-50 px-2 py-0.5 rounded-md shrink-0">
                  {selectedHub.opportunitiesCount} Active Roles
                </span>
              </div>
              <p className="text-[11px] text-[#64748B] truncate mt-0.5">
                Spotlight: {selectedHub.featuredRole}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 scrollbar-none">
            {GLOBAL_HUBS.map((hub) => (
              <button
                key={hub.id}
                type="button"
                onClick={() => handleHubSelect(hub)}
                className={`px-2.5 py-1.5 text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap shrink-0 ${
                  selectedHub.id === hub.id
                    ? 'bg-[#111827] text-white shadow-xs'
                    : 'bg-[#F8FAFC] text-[#64748B] hover:text-[#111827] hover:bg-slate-200/60'
                }`}
              >
                {hub.name}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
