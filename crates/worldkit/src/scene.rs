//! Scene tree + signals kernel, in the spirit of Godot's scene system:
//! an arena of named nodes with parent/children, path lookup
//! ("World/Player/Camera"), groups, and named signals with immediate or
//! deferred (end-of-frame) delivery. Clean-room: concepts only.
//!
//! Handles are generational: a stale NodeId from a removed node never
//! aliases a new node, it just stops resolving.

use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct NodeId {
    index: u32,
    generation: u32,
}

#[derive(Clone, Debug)]
struct Node {
    name: String,
    parent: Option<NodeId>,
    children: Vec<NodeId>,
    groups: Vec<String>,
    alive: bool,
    generation: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub enum SignalArg {
    None,
    Number(f64),
    Text(String),
    Node(NodeId),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Delivery {
    pub signal: String,
    pub from: NodeId,
    pub to: NodeId,
    pub arg: SignalArg,
}

#[derive(Clone, Debug)]
struct Connection {
    signal: String,
    from: NodeId,
    to: NodeId,
    deferred: bool,
}

#[derive(Default)]
pub struct Scene {
    nodes: Vec<Node>,
    free: Vec<u32>,
    connections: Vec<Connection>,
    deferred_queue: Vec<Delivery>,
}

impl Scene {
    pub fn new() -> Self {
        Self::default()
    }

    fn slot(&self, id: NodeId) -> Option<&Node> {
        self.nodes
            .get(id.index as usize)
            .filter(|n| n.alive && n.generation == id.generation)
    }
    fn slot_mut(&mut self, id: NodeId) -> Option<&mut Node> {
        self.nodes
            .get_mut(id.index as usize)
            .filter(|n| n.alive && n.generation == id.generation)
    }
    pub fn is_alive(&self, id: NodeId) -> bool {
        self.slot(id).is_some()
    }
    pub fn name(&self, id: NodeId) -> Option<&str> {
        self.slot(id).map(|n| n.name.as_str())
    }
    pub fn parent(&self, id: NodeId) -> Option<NodeId> {
        self.slot(id).and_then(|n| n.parent)
    }
    pub fn children(&self, id: NodeId) -> Vec<NodeId> {
        self.slot(id)
            .map(|n| n.children.clone())
            .unwrap_or_default()
    }
    pub fn node_count(&self) -> usize {
        self.nodes.iter().filter(|n| n.alive).count()
    }

    /// Add a node under `parent` (None = root level). Sibling names are
    /// made unique Godot-style by suffixing: "Rock", "Rock2", "Rock3".
    pub fn add_node(&mut self, parent: Option<NodeId>, name: &str) -> Option<NodeId> {
        if let Some(p) = parent {
            self.slot(p)?;
        }
        let unique = self.unique_sibling_name(parent, name);
        let id = if let Some(index) = self.free.pop() {
            let slot = &mut self.nodes[index as usize];
            slot.generation = slot.generation.wrapping_add(1);
            let generation = slot.generation;
            *slot = Node {
                name: unique,
                parent,
                children: Vec::new(),
                groups: Vec::new(),
                alive: true,
                generation,
            };
            NodeId { index, generation }
        } else {
            let index = self.nodes.len() as u32;
            self.nodes.push(Node {
                name: unique,
                parent,
                children: Vec::new(),
                groups: Vec::new(),
                alive: true,
                generation: 0,
            });
            NodeId {
                index,
                generation: 0,
            }
        };
        if let Some(p) = parent {
            if let Some(node) = self.slot_mut(p) {
                node.children.push(id);
            }
        }
        Some(id)
    }

    fn unique_sibling_name(&self, parent: Option<NodeId>, name: &str) -> String {
        let taken: Vec<&str> = match parent {
            Some(p) => self
                .children(p)
                .iter()
                .filter_map(|c| self.name(*c))
                .collect(),
            None => self
                .nodes
                .iter()
                .filter(|n| n.alive && n.parent.is_none())
                .map(|n| n.name.as_str())
                .collect(),
        };
        if !taken.contains(&name) {
            return name.to_string();
        }
        let mut i = 2;
        loop {
            let candidate = format!("{name}{i}");
            if !taken.contains(&candidate.as_str()) {
                return candidate;
            }
            i += 1;
        }
    }

    /// Remove a node and its whole subtree. Connections touching removed
    /// nodes are dropped; queued deferred deliveries to them are dropped
    /// at flush time.
    pub fn remove_node(&mut self, id: NodeId) -> bool {
        if self.slot(id).is_none() {
            return false;
        }
        let mut stack = vec![id];
        let mut removed = Vec::new();
        while let Some(cur) = stack.pop() {
            if let Some(node) = self.slot(cur) {
                stack.extend(node.children.iter().copied());
                removed.push(cur);
            }
        }
        if let Some(p) = self.parent(id) {
            if let Some(node) = self.slot_mut(p) {
                node.children.retain(|c| *c != id);
            }
        }
        for rid in &removed {
            if let Some(node) = self.nodes.get_mut(rid.index as usize) {
                node.alive = false;
                node.children.clear();
                node.groups.clear();
            }
            self.free.push(rid.index);
        }
        self.connections
            .retain(|c| !removed.contains(&c.from) && !removed.contains(&c.to));
        true
    }

    /// Reparent, refusing cycles (a node cannot become its own ancestor).
    pub fn reparent(&mut self, id: NodeId, new_parent: Option<NodeId>) -> bool {
        if self.slot(id).is_none() {
            return false;
        }
        let mut cursor = new_parent;
        while let Some(cur) = cursor {
            if cur == id {
                return false;
            }
            cursor = self.parent(cur);
        }
        if let Some(old) = self.parent(id) {
            if let Some(node) = self.slot_mut(old) {
                node.children.retain(|c| *c != id);
            }
        }
        if let Some(node) = self.slot_mut(id) {
            node.parent = new_parent;
        }
        if let Some(p) = new_parent {
            if let Some(node) = self.slot_mut(p) {
                node.children.push(id);
            }
        }
        true
    }

    /// Resolve "A/B/C" from a root-level node, or relative to `from`
    /// when the path starts with "./" segments handled by the caller:
    /// here a leading segment matching a child of `from` wins, else the
    /// path is read from the roots. ".." climbs one level.
    pub fn get_node(&self, from: Option<NodeId>, path: &str) -> Option<NodeId> {
        let mut parts = path.split('/').filter(|s| !s.is_empty() && *s != ".");
        let first = parts.next()?;
        let mut cur = if first == ".." {
            self.parent(from?)?
        } else if let Some(f) = from {
            match self.child_named(f, first) {
                Some(c) => c,
                None => self.root_named(first)?,
            }
        } else {
            self.root_named(first)?
        };
        for part in parts {
            cur = if part == ".." {
                self.parent(cur)?
            } else {
                self.child_named(cur, part)?
            };
        }
        Some(cur)
    }

    fn child_named(&self, parent: NodeId, name: &str) -> Option<NodeId> {
        self.children(parent)
            .into_iter()
            .find(|c| self.name(*c) == Some(name))
    }
    fn root_named(&self, name: &str) -> Option<NodeId> {
        self.nodes.iter().enumerate().find_map(|(i, n)| {
            if n.alive && n.parent.is_none() && n.name == name {
                Some(NodeId {
                    index: i as u32,
                    generation: n.generation,
                })
            } else {
                None
            }
        })
    }

    /// Full path from the root, e.g. "World/Player/Camera".
    pub fn path_of(&self, id: NodeId) -> Option<String> {
        let mut parts = Vec::new();
        let mut cur = Some(id);
        while let Some(c) = cur {
            parts.push(self.name(c)?.to_string());
            cur = self.parent(c);
        }
        parts.reverse();
        Some(parts.join("/"))
    }

    pub fn add_to_group(&mut self, id: NodeId, group: &str) -> bool {
        match self.slot_mut(id) {
            Some(node) => {
                if !node.groups.iter().any(|g| g == group) {
                    node.groups.push(group.to_string());
                }
                true
            }
            None => false,
        }
    }
    pub fn group_members(&self, group: &str) -> Vec<NodeId> {
        self.nodes
            .iter()
            .enumerate()
            .filter(|(_, n)| n.alive && n.groups.iter().any(|g| g == group))
            .map(|(i, n)| NodeId {
                index: i as u32,
                generation: n.generation,
            })
            .collect()
    }

    /// Connect `from`'s named signal to `to`. Deferred connections queue
    /// until `flush_deferred` (the end-of-frame point).
    pub fn connect(&mut self, from: NodeId, signal: &str, to: NodeId, deferred: bool) -> bool {
        if self.slot(from).is_none() || self.slot(to).is_none() {
            return false;
        }
        let exists = self
            .connections
            .iter()
            .any(|c| c.from == from && c.to == to && c.signal == signal && c.deferred == deferred);
        if !exists {
            self.connections.push(Connection {
                signal: signal.to_string(),
                from,
                to,
                deferred,
            });
        }
        true
    }

    /// Emit a signal; returns immediate deliveries in connection order.
    /// Deferred deliveries queue. Deliveries are data: the caller (game
    /// code, or the TS bridge later) decides what a delivery does, which
    /// keeps this kernel free of callback/borrow problems.
    pub fn emit(&mut self, from: NodeId, signal: &str, arg: SignalArg) -> Vec<Delivery> {
        let mut out = Vec::new();
        for c in &self.connections {
            if c.from == from && c.signal == signal && self.is_alive(c.to) {
                let delivery = Delivery {
                    signal: signal.to_string(),
                    from,
                    to: c.to,
                    arg: arg.clone(),
                };
                if c.deferred {
                    self.deferred_queue.push(delivery);
                } else {
                    out.push(delivery);
                }
            }
        }
        out
    }

    pub fn flush_deferred(&mut self) -> Vec<Delivery> {
        let queue = std::mem::take(&mut self.deferred_queue);
        queue
            .into_iter()
            .filter(|d| self.is_alive(d.from) && self.is_alive(d.to))
            .collect()
    }

    /// Depth-first traversal order (parent before children), the order
    /// _ready-style callbacks would run in reverse and _process in order.
    pub fn traversal(&self, root: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        let mut stack = vec![root];
        while let Some(cur) = stack.pop() {
            if self.slot(cur).is_none() {
                continue;
            }
            out.push(cur);
            let children = self.children(cur);
            stack.extend(children.iter().rev().copied());
        }
        out
    }

    /// Signal connection census, for diagnostics and the TS manifest.
    pub fn connection_counts(&self) -> HashMap<String, usize> {
        let mut counts = HashMap::new();
        for c in &self.connections {
            *counts.entry(c.signal.clone()).or_insert(0) += 1;
        }
        counts
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn world() -> (Scene, NodeId, NodeId, NodeId) {
        let mut s = Scene::new();
        let world = s.add_node(None, "World").unwrap();
        let player = s.add_node(Some(world), "Player").unwrap();
        let camera = s.add_node(Some(player), "Camera").unwrap();
        (s, world, player, camera)
    }

    #[test]
    fn paths_resolve_and_round_trip() {
        let (s, _w, player, camera) = world();
        assert_eq!(s.get_node(None, "World/Player/Camera"), Some(camera));
        assert_eq!(s.get_node(Some(player), "Camera"), Some(camera));
        assert_eq!(s.get_node(Some(camera), "../Camera"), Some(camera));
        assert_eq!(s.get_node(None, "World/Nope"), None);
        assert_eq!(s.path_of(camera).as_deref(), Some("World/Player/Camera"));
    }

    #[test]
    fn sibling_names_are_made_unique() {
        let mut s = Scene::new();
        let w = s.add_node(None, "World").unwrap();
        let a = s.add_node(Some(w), "Rock").unwrap();
        let b = s.add_node(Some(w), "Rock").unwrap();
        assert_eq!(s.name(a), Some("Rock"));
        assert_eq!(s.name(b), Some("Rock2"));
    }

    #[test]
    fn signals_immediate_deferred_and_removed() {
        let (mut s, _w, player, camera) = world();
        let hud = s.add_node(None, "Hud").unwrap();
        assert!(s.connect(player, "health_changed", hud, false));
        assert!(s.connect(player, "health_changed", camera, true));
        let now = s.emit(player, "health_changed", SignalArg::Number(73.0));
        assert_eq!(now.len(), 1);
        assert_eq!(now[0].to, hud);
        assert_eq!(now[0].arg, SignalArg::Number(73.0));
        let later = s.flush_deferred();
        assert_eq!(later.len(), 1);
        assert_eq!(later[0].to, camera);
        // Removing the receiver drops the connection and queued delivery.
        assert!(s.connect(player, "died", camera, true));
        s.emit(player, "died", SignalArg::None);
        assert!(s.remove_node(camera));
        assert!(s.flush_deferred().is_empty());
        assert!(s.emit(player, "health_changed", SignalArg::None).len() == 1);
    }

    #[test]
    fn stale_handle_never_aliases() {
        let mut s = Scene::new();
        let a = s.add_node(None, "A").unwrap();
        assert!(s.remove_node(a));
        let b = s.add_node(None, "B").unwrap();
        assert!(!s.is_alive(a));
        assert!(s.is_alive(b));
        assert_eq!(s.name(a), None);
    }

    #[test]
    fn reparent_refuses_cycles_and_groups_work() {
        let (mut s, world, player, camera) = world();
        assert!(!s.reparent(world, Some(camera)));
        assert!(s.reparent(camera, Some(world)));
        assert_eq!(s.parent(camera), Some(world));
        assert!(s.add_to_group(player, "players"));
        assert!(s.add_to_group(camera, "players"));
        assert_eq!(s.group_members("players").len(), 2);
        let order = s.traversal(world);
        assert_eq!(order[0], world);
        assert_eq!(order.len(), 3);
    }
}
