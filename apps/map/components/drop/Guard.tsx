"use client";
// A fault in one part of the interface takes away that part, never the city under it.

import { Component, type ReactNode } from "react";

export default class Guard extends Component<{ children: ReactNode; onFault?: () => void }, { fault: boolean }> {
  state = { fault: false };
  static getDerivedStateFromError() {
    return { fault: true };
  }
  componentDidCatch(error: unknown) {
    console.error(error);
    this.props.onFault?.();
  }
  render() {
    return this.state.fault ? null : this.props.children;
  }
}
