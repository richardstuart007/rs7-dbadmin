'use client'

//==============================================================================================
//  1) DESCRIPTION
//    useDuplicateRun — starts a duplicate run on the server and follows its progress, for any tab
//    that has a button for it.
//
//    Parameters:
//      group_name — which button's runs to follow (dba_group_name)
//      caller     — calling component, for logging
//      onFinished — called once with each run that has finished
//
//    Returns:
//      run     — the live state, or null when there is none since the dev server started
//      logs    — the finished steps of that run, or of the latest one recorded
//      logsOk  — false when tdba_log could not be read
//      copying — true from the click until the run has finished
//      problem — why it could not be started or followed, otherwise ''
//      start   — starts a run
//
//  2) NOTES
//    A run carries on when the page is closed or reloaded; it is picked up again on opening the
//    page, and when its window gets the focus (e.g. started in another browser tab).
//==============================================================================================

import { useEffect, useRef, useState } from 'react'
import { start_duplicate, fetch_duplicate_state } from '@/src/actions/duplicateActions'
import type { DbaLog } from '@/src/actions/dbaLog'
import type { DuplicateRequest, DuplicateRun } from '@/src/lib/duplicateRun'
import { DUPLICATE_POLL_MS } from '@/src/lib/constants'

type StartRequest = Omit<DuplicateRequest, 'group_name' | 'caller'>

export function useDuplicateRun({ group_name, caller, onFinished }: {
  group_name: string
  caller:     string
  onFinished: (run: DuplicateRun) => void
}): {
  run:     DuplicateRun | null
  logs:    DbaLog[]
  logsOk:  boolean
  copying: boolean
  problem: string
  start:   (request: StartRequest) => Promise<void>
} {
  const [run, setRun]           = useState<DuplicateRun | null>(null)
  const [logs, setLogs]         = useState<DbaLog[]>([])
  const [logsOk, setLogsOk]     = useState(true)
  const [starting, setStarting] = useState(false)
  const [problem, setProblem]   = useState('')

  //
  //  onFinished is kept in a ref so the polling always calls the latest one
  //
  const onFinishedRef    = useRef(onFinished)
  const finishedGroupRef = useRef<number | null>(null)
  const wasRunningRef    = useRef(false)
  const running          = run?.running ?? false

  useEffect(() => {
    onFinishedRef.current = onFinished
  })

  useEffect(() => {
    void load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  //
  //  Follow a running copy. The next read starts only after the last one has been answered.
  //
  useEffect(() => {
    if (!running) return
    let cancelled = false
    async function poll() {
      while (!cancelled) {
        await new Promise(resolve => setTimeout(resolve, DUPLICATE_POLL_MS))
        if (!cancelled) await load()
      }
    }
    void poll()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running])

  const copying = starting || running
  return { run, logs, logsOk, copying, problem, start }

  //----------------------------------------------------------------------------------------------
  //  start — asks the server to start; if it refuses, nothing is changed and problem says why
  //  Params: request — source, target and tables
  //----------------------------------------------------------------------------------------------
  async function start(request: StartRequest): Promise<void> {
    setStarting(true)
    setProblem('')
    try {
      const result = await start_duplicate({ ...request, group_name, caller })
      if (result.started) await load()
      else setProblem(result.message)
    } catch (error) {
      setProblem(`Could not be started: ${(error as Error).message}`)
    } finally {
      setStarting(false)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  load — reads the live state and the steps from the server
  //----------------------------------------------------------------------------------------------
  async function load(): Promise<void> {
    const wasRunning = wasRunningRef.current
    try {
      const state = await fetch_duplicate_state({ group_name, caller })
      const newRun = state.run
      setRun(newRun)
      setLogs(state.logs)
      setLogsOk(state.logsOk)
      wasRunningRef.current = newRun?.running ?? false
      if (!newRun) {
        if (wasRunning) setProblem('The dev server was restarted during the copy, so the target may be part-copied. Run it again.')
        return
      }
      if (wasRunning || newRun.running) setProblem('')
      if (!newRun.running && newRun.group !== finishedGroupRef.current) {
        finishedGroupRef.current = newRun.group
        onFinishedRef.current(newRun)
      }
    } catch {
      //
      //  Only worth a message while following a copy; polling carries on and clears it
      //
      if (wasRunning) setProblem('Cannot read the progress from the server — retrying. Reload the page if this does not clear.')
    }
  }
}
