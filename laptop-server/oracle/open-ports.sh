#!/bin/bash
# Opens TCP 80 and 443 in the Ubuntu firewall (iptables) right before the final REJECT rule, and saves them for the next boot.
# The SSH rule is not touched. Idempotent: does nothing for a port that is already open.
set -e
for port in 80 443; do
  if sudo iptables -C INPUT -p tcp -m state --state NEW -m tcp --dport "$port" -j ACCEPT 2>/dev/null; then
    echo "port $port already open"
  else
    line=$(sudo iptables -L INPUT --line-numbers -n | awk '/REJECT/ {print $1; exit}')
    [ -n "$line" ] || { echo "no REJECT rule found, stopping"; exit 1; }
    sudo iptables -I INPUT "$line" -p tcp -m state --state NEW -m tcp --dport "$port" -j ACCEPT
    echo "opened port $port at position $line"
  fi
done
sudo netfilter-persistent save 2>&1 | tail -2
echo "--- INPUT now:"
sudo iptables -S INPUT
