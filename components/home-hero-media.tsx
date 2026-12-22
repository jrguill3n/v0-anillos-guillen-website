"use client"

import { useEffect, useState } from "react"
import Image from "next/image"

const poster = "/anillos-guillen-share.jpg"
const video = "https://hebbkx1anhila5yf.public.blob.vercel-storage.com/3327617-hd_1280_720_24fps-TXX7dya2ICHRcKpvzFVGsku1pT8JOY.mp4"

export function HomeHeroMedia() {
  const [loadVideo, setLoadVideo] = useState(false)
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
    const desktop = window.matchMedia("(min-width: 1024px) and (hover: hover) and (pointer: fine)")
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")
    if (connection?.saveData || !desktop.matches || reducedMotion.matches) return

    let timer: number | undefined
    const schedule = () => {
      // Give the poster and initial page resources a head start.
      timer = window.setTimeout(() => setLoadVideo(true), 1200)
    }
    if (document.readyState === "complete") schedule()
    else window.addEventListener("load", schedule, { once: true })
    return () => {
      window.removeEventListener("load", schedule)
      window.clearTimeout(timer)
    }
  }, [])

  return (
    <>
      <Image src={poster} alt="" fill sizes="100vw" preload className="object-cover opacity-40" />
      {loadVideo && (
        <video
          src={video}
          autoPlay
          loop
          muted
          playsInline
          aria-hidden="true"
          onPlaying={() => setPlaying(true)}
          className={`absolute inset-0 h-full w-full object-cover ${playing ? "opacity-40" : "opacity-0"}`}
        />
      )}
    </>
  )
}
