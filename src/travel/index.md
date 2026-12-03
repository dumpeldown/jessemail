---
layout: layouts/base.njk
title: Travel Journal
description: Reiseberichte und gesammelte Orte & Tracks auf der Karte.
date: 2026-03-14T00:26:00.000+01:00
tags: []
---

# Travel Journal

Hier findest du Reiseberichte sowie die interaktive [Reisekarte & Track-Editor](/travel/map/) mit Orten, Straßenzügen und GPX-Tracks.

## Where we have been lately

<ul>{% for post in collections.travel %}{% if post.url != page.url %}<li><a href="{{ post.url }}">{{ post.data.title }}</a> - {{ post.date | dateDisplay }}</li>{% endif %}{% endfor %}</ul>
