package com.example

import com.example.Order as PurchaseOrder
import com.example.util.Helper
import com.example.util.topHelper

fun Order.describe(): String = title + ":" + label

fun use() {
    val order = PurchaseOrder(1, "book")
    val description = order.describe()
    val kind = Kind.SPECIAL
    val label = kind.label
    val matched = Kind.SIMPLE.matches(kind)
    val empty = PurchaseOrder.empty()
    val summary = empty.summary()
    val tagged = Helper.tag(description)
    val helperName = topHelper()
}

class Chain {
    fun first(block: (Int) -> Unit): Chain = this
    fun second(): String = ""
}

fun withCallback(value: String, block: (String) -> Unit) {
    block(value)
}

fun useCallback() {
    withCallback("a") { println(it) }
    withCallback("b", { println(it) })
    val chained = Chain().first { println(it) }.second()
}

fun renameOrder(order: Order) {
    order.title = "renamed"
    val copy = order.title
}

fun orderTitles(orders: List<Order>): List<String> = orders.map { it.title }

fun pageTitles(page: com.baomidou.mybatisplus.extension.plugins.pagination.Page<Order>): List<String> =
    page.records.map { it.title }

class Box {
    var nested: Nested? = null
    class Nested {
        var label: String? = null
    }
}

fun groupedOrderTitles(orders: List<Order>): List<String>? {
    val grouped = orders.groupBy { it.title }
    return grouped["x"]?.map { item -> item.title }
}

fun walkGroupedOrders(orders: List<Order>) {
    val grouped = orders.groupBy { it.title }
    grouped["x"]?.forEach { item ->
        val name = item.title
    }
}

fun useNestedApply(): Box {
    val box = Box()
    box.nested = Box.Nested().apply {
        this.label = "nested"
    }
    return box
}
